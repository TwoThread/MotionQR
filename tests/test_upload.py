"""The signature of deploy/upload.py, checked with the example in the S3 documentation."""

import hashlib
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("upload", Path(__file__).parents[1] / "deploy" / "upload.py")
upload = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upload)


def test_signature_of_the_documented_example():
    digest = hashlib.sha256(b"Welcome to Amazon S3.").hexdigest()
    headers = {
        "Date": "Fri, 24 May 2013 00:00:00 GMT",
        "Host": "examplebucket.s3.amazonaws.com",
        "x-amz-content-sha256": digest,
        "x-amz-date": "20130524T000000Z",
        "x-amz-storage-class": "REDUCED_REDUNDANCY",
    }
    signed = upload.sign("PUT", "https://examplebucket.s3.amazonaws.com/test%24file.text", headers, digest,
                         "us-east-1", "AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY")
    assert signed.endswith("Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd")
