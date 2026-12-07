#!/usr/bin/env python3
"""Offline validation only: existing Recall MLXST or a loopback chat endpoint.

No model downloads, product settings, app IPC, or personal databases are used.
The MLXST reader preserves the bytes of each installed F16/U32 tensor.
"""
from __future__ import annotations

import argparse
import base64
import copy
import hashlib
import io
import json
import math
import os
from pathlib import Path
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener


def sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def loopback_endpoint(value):
    url = urlsplit(value)
    if (url.scheme != 'http' or url.hostname not in {'127.0.0.1', '::1', 'localhost'}
            or url.username or url.password or url.query or url.fragment):
        raise ValueError('Use an unauthenticated http:// loopback endpoint only')
    return value.rstrip('/')


def local_images(messages):
    """Reject remote images before either backend can fetch one."""
    images = []
    for message in messages:
        content = message.get('content')
        if not isinstance(content, list):
            continue
        for part in content:
            if part.get('type') == 'image_url':
                value = part['image_url']['url']
                if value.startswith('data:'):
                    if ';base64,' not in value:
                        raise ValueError('Image data URIs must use base64')
                elif urlsplit(value).scheme or value.startswith('//'):
                    raise ValueError('Network image URLs are disabled')
                else:
                    value = str(Path(value).expanduser().resolve(strict=True))
                images.append(value)
    return images


class RssSampler:
    """Observed process RSS, not full GPU allocation/physical footprint."""
    def __init__(self, pid):
        self.pid, self.samples = pid, []
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.run, daemon=True)

    def run(self):
        if self.pid is None or os.name == 'nt':
            return
        while not self.stopped.is_set():
            try:
                value = subprocess.check_output(
                    ['ps', '-o', 'rss=', '-p', str(self.pid)], text=True,
                    stderr=subprocess.DEVNULL,
                ).strip()
                self.samples.append(int(value) * 1024)
            except (OSError, ValueError, subprocess.SubprocessError):
                return
            self.stopped.wait(.25)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *unused):
        self.stopped.set()
        self.thread.join(timeout=1)

    def result(self):
        return {'rss_sample_peak_bytes': max(self.samples) if self.samples else None,
                'rss_samples': len(self.samples), 'rss_sample_pid': self.pid,
                'rss_sample_interval_ms': 250}


class HttpBackend:
    def __init__(self, endpoint, model_id, timeout):
        self.endpoint = loopback_endpoint(endpoint)
        self.model_id, self.timeout = model_id, timeout
        # Ignore shell proxy settings even for local requests.
        self.opener = build_opener(ProxyHandler({}))
        self.metadata = {'backend': 'loopback-http', 'endpoint': self.endpoint,
                         'requested_model': model_id}

    def generate(self, original):
        body = copy.deepcopy(original)
        if body.get('stream'):
            raise ValueError('Only non-streaming validation requests are supported')
        local_images(body['messages'])
        body.update(model=self.model_id, stream=False)
        suffix = '/chat/completions' if self.endpoint.endswith('/v1') else '/v1/chat/completions'
        request = Request(self.endpoint + suffix, data=json.dumps(body).encode(),
                          headers={'Content-Type': 'application/json'})
        with self.opener.open(request, timeout=self.timeout) as stream:
            answer = json.load(stream)
        choice = answer['choices'][0]
        return {'content': choice['message'].get('content', ''),
                'finish_reason': choice.get('finish_reason'), 'ok': True,
                'reported_model': answer.get('model'), 'usage': answer.get('usage'),
                'constrained': bool(body.get('response_format')),
                'timings': answer.get('timings'),
                **(answer.get('local_metrics') or {})}

    def close(self):
        pass


class RecallBackend:
    def __init__(self, model_dir, model_id):
        os.environ['HF_HUB_OFFLINE'] = '1'
        os.environ['TRANSFORMERS_OFFLINE'] = '1'
        import mlx.core as mx
        import numpy as np
        import mlx_vlm.utils as utils
        from importlib.metadata import version

        self.mx, self.np, self.model_id = mx, np, model_id
        self.source = Path(model_dir).expanduser().resolve(strict=True)
        self.weight = self.source / 'model.mlxst'
        if not self.weight.is_file():
            raise ValueError('Expected the existing model.mlxst file in --model-dir')
        self.temporary = tempfile.TemporaryDirectory(prefix='focusdesk-local-validation-')
        target = Path(self.temporary.name)
        # Symlink existing metadata. No tensor/container is converted or copied.
        for path in self.source.iterdir():
            if path.is_file() and path.suffix in {'.json', '.jinja'}:
                (target / path.name).symlink_to(path)
        (target / 'model.safetensors').symlink_to(self.weight)
        original_loader = utils._load_safetensors

        def load_container(path):
            if Path(path).resolve() != self.weight:
                return original_loader(path)
            return self.read_arrays()

        utils._load_safetensors = load_container
        started = time.perf_counter()
        try:
            self.model, self.processor = utils.load(str(target), lazy=False)
        except BaseException:
            self.temporary.cleanup()
            raise
        finally:
            utils._load_safetensors = original_loader
        elapsed = (time.perf_counter() - started) * 1000
        self.metadata.update(
            backend='direct-read-only-mlxst', model_id=model_id,
            model_sha256=sha256_file(self.weight), model_bytes=self.weight.stat().st_size,
            config=json.loads((self.source / 'config.json').read_text(encoding='utf-8')),
            resource_sha256={path.name: sha256_file(path) for path in self.source.iterdir()
                             if path.is_file() and path.suffix in {'.json', '.jinja'}},
            load_ms=elapsed,
            packages={name: version(name) for name in
                      ['mlx', 'mlx-vlm', 'transformers', 'llguidance', 'numpy']},
            no_weight_copy=True,
        )

    def read_arrays(self):
        sizes, dtypes = {'F16': 2, 'U32': 4}, {'F16': '<f2', 'U32': '<u4'}
        weights, checked = {}, []
        with self.weight.open('rb') as stream:
            if stream.read(8) != b'MLXST\0\1\0':
                raise ValueError('Unsupported MLXST magic/version')
            size, = struct.unpack('<Q', stream.read(8))
            if not 0 < size < 16 * 1024 * 1024:
                raise ValueError('Invalid container header length')
            header = json.loads(stream.read(size))
            meta = header.get('__metadata__', {})
            page = int(meta.get('mlxst_page_size', meta.get('page_size', 16384)))
            if page <= 0 or page > 1024 * 1024 or page & (page - 1):
                raise ValueError('Invalid MLXST page alignment')
            payload = (16 + size + page - 1) // page * page
            total = self.weight.stat().st_size
            for name, entry in header.items():
                if name == '__metadata__':
                    continue
                dtype, shape = entry['dtype'], entry['shape']
                if dtype not in sizes or any(not isinstance(x, int) or x < 0 for x in shape):
                    raise ValueError('Unsupported tensor dtype/shape: ' + name)
                start, end = entry['data_offsets']
                expected = math.prod(shape) * sizes[dtype]
                if (start < 0 or start % page or end - start != expected
                        or payload + end > total):
                    raise ValueError('Invalid tensor bounds: ' + name)
                stream.seek(payload + start)
                raw = stream.read(expected)
                array = self.mx.array(self.np.frombuffer(raw, dtype=dtypes[dtype]).reshape(shape))
                self.mx.eval(array)
                digest = hashlib.sha256(raw).hexdigest()
                if digest != hashlib.sha256(self.np.array(array).tobytes()).hexdigest():
                    raise ValueError('Tensor round-trip hash mismatch: ' + name)
                weights[name] = array
                checked.append({'name': name, 'sha256': digest, 'bytes': len(raw)})
        self.metadata = {'tensor_count': len(checked), 'all_tensor_hashes_equal': True,
                         'tensor_hashes': checked}
        return weights

    def generate(self, body):
        from PIL import Image
        from mlx_vlm import generate
        from mlx_vlm.prompt_utils import apply_chat_template
        from mlx_vlm.structured import build_json_schema_logits_processor
        supported = {'model', 'messages', 'stream', 'max_tokens', 'temperature', 'seed',
                     'response_format', 'chat_template_kwargs', 'top_p', 'top_k',
                     'repetition_penalty'}
        unknown = sorted(set(body) - supported)
        if unknown:
            raise ValueError('Unsupported direct Recall request fields: ' + ', '.join(unknown))
        if body.get('stream'):
            raise ValueError('Only non-streaming validation requests are supported')
        self.mx.reset_peak_memory()
        messages = copy.deepcopy(body['messages'])
        images = []
        for value in local_images(messages):
            if value.startswith('data:'):
                image = Image.open(io.BytesIO(base64.b64decode(value.split(',', 1)[1])))
            else:
                image = Image.open(value)
            images.append(image.convert('RGB'))
        template = dict(body.get('chat_template_kwargs') or {})
        template.setdefault('enable_thinking', False)
        prompt = apply_chat_template(self.processor, self.model.config, messages,
                                     num_images=len(images), **template)
        options = {'max_tokens': body.get('max_tokens', 512),
                   'temperature': body.get('temperature', 0)}
        for name in ['top_p', 'top_k', 'repetition_penalty']:
            if name in body:
                options[name] = body[name]
        fmt = body.get('response_format')
        if fmt:
            if fmt['type'] == 'json_schema':
                schema = fmt['json_schema']['schema']
            elif fmt['type'] == 'json_object':
                schema = {'type': 'object'}
            else:
                raise ValueError('Unsupported response_format')
            tokenizer = getattr(self.processor, 'tokenizer', self.processor)
            options['logits_processors'] = [build_json_schema_logits_processor(tokenizer, schema)]
        self.mx.random.seed(body.get('seed', 0))
        answer = generate(self.model, self.processor, prompt, image=images or None,
                          verbose=False, **options)
        return {'content': answer.text, 'finish_reason': answer.finish_reason, 'ok': True,
                'reported_model': self.model_id, 'constrained': bool(fmt),
                'usage': {'prompt_tokens': answer.prompt_tokens,
                          'completion_tokens': answer.generation_tokens},
                'mlx_peak_bytes': self.mx.get_peak_memory(),
                'mlx_active_bytes': self.mx.get_active_memory()}

    def close(self):
        self.temporary.cleanup()


def batch(args, backend):
    source = Path(args.input)
    digest = sha256_file(source)
    if args.expected_sha256 and digest != args.expected_sha256.lower():
        raise ValueError('Frozen input SHA256 mismatch; no requests sent')
    rows = [json.loads(line) for line in source.read_text(encoding='utf-8').splitlines() if line.strip()]
    ids = [row['id'] for row in rows]
    if len(set(ids)) != len(ids):
        raise ValueError('Duplicate benchmark ids')
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('w' if args.overwrite else 'x', encoding='utf-8') as stream:
        for row in rows:
            sampler = RssSampler(os.getpid() if args.backend == 'recall' else args.pid)
            with sampler:
                started = time.perf_counter()
                try:
                    result = backend.generate(row['body'])
                except Exception as exc:
                    result = {'content': '', 'finish_reason': None, 'ok': False,
                              'error': str(exc)}
                elapsed = (time.perf_counter() - started) * 1000
            result.update(id=row['id'], model=args.model_id, latency_ms=round(elapsed, 3),
                          **sampler.result())
            stream.write(json.dumps(result, ensure_ascii=False) + '\n')
            stream.flush()
    if args.metadata_out:
        Path(args.metadata_out).write_text(json.dumps(
            {'input_sha256': digest, 'rows': len(rows), **backend.metadata}, indent=2), encoding='utf-8')
    print(json.dumps({'event': 'batch_complete', 'rows': len(rows),
                      'input_sha256': digest, 'output': str(output)}), file=sys.stderr)


def serve(args, backend):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.0'

        def reply(self, status, value):
            data = json.dumps(value, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == '/health':
                self.reply(200, {'status': 'ok', 'model': args.model_id, 'serial': True})
            elif self.path == '/v1/models':
                self.reply(200, {'object': 'list', 'data':
                    [{'id': args.model_id, 'object': 'model', 'owned_by': 'local'}]})
            else:
                self.reply(404, {'error': {'message': 'Unknown endpoint'}})

        def do_POST(self):
            if self.path != '/v1/chat/completions':
                self.reply(404, {'error': {'message': 'Unknown endpoint'}})
                return
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 40 * 1024 * 1024:
                    raise ValueError('Request size out of range')
                body = json.loads(self.rfile.read(length))
                if body.get('stream'):
                    raise ValueError('Only non-streaming validation requests are supported')
                started = time.perf_counter()
                result = backend.generate(body)
                usage = dict(result.get('usage') or {})
                usage['total_tokens'] = usage.get('prompt_tokens', 0) + usage.get('completion_tokens', 0)
                self.reply(200, {'id': 'local-' + str(time.time_ns()),
                    'object': 'chat.completion', 'created': int(time.time()),
                    'model': args.model_id, 'choices': [{'index': 0,
                        'message': {'role': 'assistant', 'content': result['content']},
                        'finish_reason': result['finish_reason']}], 'usage': usage,
                    'local_metrics': {'latency_ms': (time.perf_counter() - started) * 1000,
                                      'mlx_peak_bytes': result.get('mlx_peak_bytes')}})
            except Exception as exc:
                self.reply(500, {'error': {'message': str(exc), 'type': 'local_validation_error'}})

    server = HTTPServer(('127.0.0.1', args.port), Handler)
    state = {'pid': os.getpid(), 'endpoint': f'http://127.0.0.1:{server.server_port}',
             'model': args.model_id, 'active': True, 'serial': True}
    state_file = Path(args.state_file)
    state_file.write_text(json.dumps(state, indent=2), encoding='utf-8')
    print(json.dumps(state), flush=True)

    def stop(signum, frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    try:
        server.serve_forever(poll_interval=.25)
    finally:
        server.server_close()
        state['active'] = False
        state_file.write_text(json.dumps(state, indent=2), encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['batch', 'serve'])
    parser.add_argument('--backend', choices=['http', 'recall'], required=True)
    parser.add_argument('--endpoint', help='Existing loopback OpenAI-compatible endpoint')
    parser.add_argument('--model-dir', help='User-owned existing Recall model directory')
    parser.add_argument('--model-id', required=True)
    parser.add_argument('--input')
    parser.add_argument('--output')
    parser.add_argument('--expected-sha256')
    parser.add_argument('--metadata-out')
    parser.add_argument('--overwrite', action='store_true')
    parser.add_argument('--pid', type=int, help='Existing HTTP server PID for optional RSS sampling')
    parser.add_argument('--timeout', type=float, default=180, help='HTTP request timeout in seconds')
    parser.add_argument('--port', type=int, default=0, help='Recall serve port; 0 chooses a random port')
    parser.add_argument('--state-file', help='Private file receiving temporary serve endpoint/PID')
    args = parser.parse_args()
    if args.mode == 'batch' and (not args.input or not args.output):
        parser.error('batch requires --input and --output')
    if args.mode == 'serve' and (args.backend != 'recall' or not args.state_file):
        parser.error('serve requires --backend recall and --state-file')
    if args.backend == 'recall' and not args.model_dir:
        parser.error('Recall requires --model-dir; this tool never downloads weights')
    if args.backend == 'http' and not args.endpoint:
        parser.error('HTTP requires --endpoint')
    # Fail a bad frozen hash before loading a model or sending any request.
    if args.mode == 'batch' and args.expected_sha256:
        if sha256_file(args.input) != args.expected_sha256.lower():
            parser.error('Frozen input SHA256 mismatch; no model loaded/request sent')
    backend = (RecallBackend(args.model_dir, args.model_id) if args.backend == 'recall'
               else HttpBackend(args.endpoint, args.model_id, args.timeout))
    try:
        (batch if args.mode == 'batch' else serve)(args, backend)
    finally:
        backend.close()


if __name__ == '__main__':
    main()
