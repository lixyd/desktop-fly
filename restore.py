import argparse,hashlib,json,os,tarfile,io,subprocess,threading
from pathlib import Path
class Parts(io.RawIOBase):
 def __init__(self,paths):self.paths=iter(paths);self.current=None
 def readable(self):return True
 def read(self,n=-1):
  if n<0:n=1024*1024
  out=bytearray()
  while len(out)<n:
   if self.current is None:
    try:self.current=open(next(self.paths),'rb')
    except StopIteration:break
   b=self.current.read(n-len(out))
   if b:out.extend(b)
   else:self.current.close();self.current=None
  return bytes(out)
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--destination',required=True);ap.add_argument('--key');args=ap.parse_args()
 repo=Path(__file__).resolve().parent;manifest=json.loads((repo/'manifest.json').read_text());root=Path(args.destination).resolve();root.mkdir(parents=True,exist_ok=True)
 for part in manifest['parts']:
  h=hashlib.sha256()
  with open(repo/part['path'],'rb') as f:
   for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
  if h.hexdigest()!=part['sha256']:raise RuntimeError('Archive part mismatch: '+part['path'])
 stream=Parts([repo/p['path'] for p in manifest['parts']]);proc=None;thread=None
 if manifest['encrypted']:
  if not args.key:raise RuntimeError('This vault requires --key recovery-key.txt')
  proc=subprocess.Popen(['openssl','enc','-d','-aes-256-cbc','-pbkdf2','-iter','200000','-pass','file:'+str(Path(args.key).resolve())],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
  source_stream=stream
  def feed():
   try:
    for b in iter(lambda:source_stream.read(1024*1024),b''):proc.stdin.write(b)
   finally:proc.stdin.close()
  thread=threading.Thread(target=feed);thread.start();stream=proc.stdout
 expected={r['path']:r for r in manifest['files']};seen=set()
 with tarfile.open(fileobj=stream,mode='r|gz') as tar:
  for m in tar:
   if m.name not in expected:raise RuntimeError('Unexpected archive member: '+m.name)
   row=expected[m.name];p=root/m.name
   if not p.parent.resolve().is_relative_to(root):raise RuntimeError('Unsafe path: '+m.name)
   p.parent.mkdir(parents=True,exist_ok=True)
   if p.exists() or p.is_symlink():raise RuntimeError('Destination already exists: '+str(p))
   if m.issym():
    if m.linkname!=row['symlink']:raise RuntimeError('Symlink mismatch')
    p.symlink_to(m.linkname)
   elif m.isfile():
    h=hashlib.sha256();f=tar.extractfile(m)
    with open(p,'xb') as out:
     for b in iter(lambda:f.read(1024*1024),b''):out.write(b);h.update(b)
    os.chmod(p,row['mode']);os.utime(p,(m.mtime,m.mtime))
    if h.hexdigest()!=row['sha256']:raise RuntimeError('Restored file mismatch: '+m.name)
   else:raise RuntimeError('Unsupported member type')
   seen.add(m.name)
 if proc:
  for unused in iter(lambda:stream.read(1024*1024),b''):pass
  thread.join()
  if proc.wait()!=0:raise RuntimeError('Vault decryption failed')
 if seen!=set(expected):raise RuntimeError('Missing files')
 print('RESTORE VERIFIED:',len(seen),'files; destination:',root)
if __name__=='__main__':main()
