"""Exchange a single-use public key for a sealed, digest-pinned static web fixture."""
import os,sys,hashlib,io,tarfile,pathlib
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey,X25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding,PublicFormat,PrivateFormat,NoEncryption
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
tmp=pathlib.Path(os.environ['RUNNER_TEMP'])
secret=tmp/'ephemeral'
if sys.argv[1]=='init':
    os.umask(0o077)
    x=X25519PrivateKey.generate()
    secret.write_bytes(x.private_bytes(Encoding.Raw,PrivateFormat.Raw,NoEncryption()))
    pk=x.public_key().public_bytes(Encoding.Raw,PublicFormat.Raw).hex()
    (tmp/'public.txt').write_text(pk)
    print('public='+pk)
else:
    x=X25519PrivateKey.from_private_bytes(secret.read_bytes())
    secret.unlink()
    msg=bytes.fromhex(sys.stdin.read().strip())
    dh=x.exchange(X25519PublicKey.from_public_bytes(msg[:32]))
    aes=HKDF(algorithm=hashes.SHA256(),length=32,salt=None,info=b'preview-key').derive(dh)
    key=AESGCM(aes).decrypt(msg[32:44],msg[44:],os.environ['GITHUB_RUN_ID'].encode())
    enc=b''.join(p.read_bytes() for p in sorted(pathlib.Path('sealed').glob('part*')))
    assert hashlib.sha256(enc).hexdigest()=='27dc0f0baabb6b7aa009082e85fc32d0c8b534169f2515d10341cb96a9f39b93'
    data=AESGCM(key).decrypt(enc[:12],enc[12:],b'qa2phones')
    assert hashlib.sha256(data).hexdigest()=='5462cd728712ea295319df703908a3275d9f82a6cf99f64da8fcae2dfcc3064a'
    with tarfile.open(fileobj=io.BytesIO(data),mode='r:xz') as tar:
        assert all(t.isfile() for t in tar)
        tar.extractall(tmp/'fixture',filter='data')
    print('QA: verified static preview qa2phones')
