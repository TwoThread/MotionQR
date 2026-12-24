"""Put one file in a bucket: upload.py <file> <name>.

Works with any S3 storage and needs only Python. S3_URL (https://endpoint/bucket),
S3_REGION, S3_KEY and S3_SECRET come from the environment, where other users of
the server cannot see them.
"""

import datetime
import hashlib
import hmac
import os
import sys
import urllib.parse
import urllib.request


def sign(method, url, headers, digest, region, key, secret):
    """The Authorization header of AWS Signature Version 4 for S3."""
    parts = urllib.parse.urlsplit(url)
    lower = {name.lower(): value.strip() for name, value in headers.items()}
    names = ";".join(sorted(lower))
    lines = "".join(f"{name}:{lower[name]}\n" for name in sorted(lower))
    request = "\n".join([method, parts.path, parts.query, lines, names, digest])
    moment = lower["x-amz-date"]
    scope = f"{moment[:8]}/{region}/s3/aws4_request"
    text = "\n".join(["AWS4-HMAC-SHA256", moment, scope, hashlib.sha256(request.encode()).hexdigest()])
    step = ("AWS4" + secret).encode()
    for part in (*scope.split("/"), text):
        step = hmac.new(step, part.encode(), hashlib.sha256).digest()
    return f"AWS4-HMAC-SHA256 Credential={key}/{scope},SignedHeaders={names},Signature={step.hex()}"


def main():
    path, name = sys.argv[1:]
    env = os.environ
    with open(path, "rb") as file:
        body = file.read()
    url = f"{env['S3_URL'].rstrip('/')}/{urllib.parse.quote(name)}"
    if not url.startswith("https://"):
        sys.exit("S3_URL must start with https://")
    digest = hashlib.sha256(body).hexdigest()
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    headers = {"Host": urllib.parse.urlsplit(url).netloc, "x-amz-content-sha256": digest, "x-amz-date": now}
    headers["Authorization"] = sign("PUT", url, headers, digest, env["S3_REGION"], env["S3_KEY"], env["S3_SECRET"])
    headers["Content-Type"] = "application/octet-stream"
    with urllib.request.urlopen(urllib.request.Request(url, body, headers, method="PUT"), timeout=300):
        pass


if __name__ == "__main__":
    main()
