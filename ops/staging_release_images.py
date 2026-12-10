"""Read-only ECR manifest/config checks; no image pulls or registry credentials."""
import hashlib
import json
from pathlib import Path
import re
import urllib.parse
import urllib.request
from staging_guard import run

SOURCE = 'https://github.com/someshvarivraj/telesales-dx'
ALLOWED_SOURCES = (SOURCE, 'https://github.com/aniketraturi/telesales-dx',
                   'https://github.com/morabu-india/telesales-dx')
BASE_PATH = '/telesales-dx-staging/'


def parse_manifest_response(response, digest):
    images = response.get('images', [])
    if not images or response.get('failures'):
        raise ValueError('staging ECR digest not found')
    # ECR can return one row per immutable tag even when requested by digest.
    # Aliases are valid only if every row is the same requested manifest.
    raw_manifests = {image['imageManifest'] for image in images}
    if (len(raw_manifests) != 1
            or any(image.get('imageId', {}).get('imageDigest') != digest for image in images)):
        raise ValueError('ambiguous staging ECR manifest response')
    raw = next(iter(raw_manifests)).encode()
    if 'sha256:' + hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError('staging manifest digest mismatch')
    return json.loads(raw)


def validate_release_evidence(record, sha, app, tools):
    expected = dict(kind='verified-github-build', repository='someshvarivraj/telesales-dx',
                    commit=sha, ref='refs/heads/main', basePath=BASE_PATH,
                    appDigest=app, toolsDigest=tools, ciConclusion='success', ciEvent='push')
    if (any(record.get(key) != value for key, value in expected.items())
            or any(not isinstance(record.get(key), int) or record[key] <= 0 for key in ('runId','jobId','ciRunId'))
            or not re.fullmatch(r'[0-9a-f]{64}', record.get('buildLogSha256', ''))
            or record.get('buildRunUrl') != 'https://github.com/someshvarivraj/telesales-dx/actions/runs/' + str(record.get('runId'))
            or not record.get('verifiedBy') or not record.get('verifiedAtJST')):
        raise ValueError('verified GitHub build receipt does not match exact staging release')
    return record


def load_release_evidence(sha, app, tools, root=Path('/opt/apps/telesales-dx')):
    if not re.fullmatch(r'[0-9a-f]{40}', sha):
        raise ValueError('literal release SHA required')
    path = root/'staging/release-evidence'/(sha + '.json')
    if not path.exists() and not path.is_symlink():
        return None
    for entry in (root, root/'staging', path.parent, path):
        if entry.resolve() != entry or entry.stat().st_uid != 0 or entry.stat().st_mode & 0o077:
            raise ValueError('private root-owned build receipt required')
    return validate_release_evidence(json.loads(path.read_text()), sha, app, tools)


def validate_image_config(config, sha, tools=False, evidence=None, digest=None, check_build_history=True):
    labels = config.get('config', {}).get('Labels') or {}
    labelled = (labels.get('org.opencontainers.image.revision') == sha
                and labels.get('org.opencontainers.image.source') in ALLOWED_SOURCES)
    recorded = (evidence is not None and evidence.get('commit') == sha
                and evidence.get('toolsDigest' if tools else 'appDigest') == digest
                and evidence.get('repository') == 'someshvarivraj/telesales-dx'
                and not labels.get('org.opencontainers.image.revision')
                and not labels.get('org.opencontainers.image.source'))
    if (config.get('architecture') != 'amd64' or config.get('os') != 'linux' or not (labelled or recorded)):
        raise ValueError('staging image platform/revision/source provenance missing or mismatched')
    if tools and check_build_history:
        history = [row.get('created_by', '') for row in config.get('history', [])]
        if not any('VITE_BASE_PATH=' + BASE_PATH in line and 'pnpm build' in line for line in history):
            raise ValueError('staging frontend build path evidence missing or mismatched')


def verify_release_images(app, tools, sha):
    evidence = load_release_evidence(sha, app, tools)
    def aws(*args):
        return json.loads(run(['aws', 'ecr', *args, '--region', 'ap-northeast-1', '--output', 'json',
                               '--no-cli-pager'], timeout=20))

    def manifest(repo, digest):
        response = aws('batch-get-image', '--repository-name', repo, '--image-ids', 'imageDigest=' + digest)
        return parse_manifest_response(response, digest)

    for name, digest in [('app', app), ('tools', tools)]:
        repo = 'telesales-dx-staging-' + name
        image = manifest(repo, digest)
        if 'manifests' in image:
            platform = [entry for entry in image['manifests']
                        if entry.get('platform', {}).get('os') == 'linux'
                        and entry.get('platform', {}).get('architecture') == 'amd64']
            if len(platform) != 1:
                raise ValueError('one staging linux/amd64 manifest required')
            image = manifest(repo, platform[0]['digest'])
        config_digest = image['config']['digest']
        url = aws('get-download-url-for-layer', '--repository-name', repo,
                  '--layer-digest', config_digest)['downloadUrl']
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme != 'https' or not (parsed.hostname or '').endswith('.amazonaws.com'):
            raise ValueError('unexpected ECR config download destination')
        with urllib.request.urlopen(url, timeout=10) as response:
            raw = response.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024 or 'sha256:' + hashlib.sha256(raw).hexdigest() != config_digest:
            raise ValueError('staging config size/digest mismatch')
        validate_image_config(json.loads(raw), sha, tools=name == 'tools', evidence=evidence, digest=digest)
