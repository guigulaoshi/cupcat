"""校验旧 OTIO 工程的素材引用和扩展字段（要装 opentimelineio、jsonschema）。"""
import argparse,hashlib,json,re
from pathlib import Path
import opentimelineio as otio
import jsonschema

def digest(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for b in iter(lambda:f.read(4*1024*1024),b''):h.update(b)
 return h.hexdigest()
def validate(path,schema):
 p=Path(path).resolve();raw=json.loads(p.read_text());d=raw['metadata']['vibecut'];jsonschema.validate(d,json.loads(Path(schema).read_text()));base=p.parent;assets=d['assets'];ids={a['id']:a for a in assets};assert len(ids)==len(assets),'Duplicate asset id'
 sources=[a for a in assets if a['role']=='source'];assert sources,'Missing source recording'
 assert len({a['sha256'] for a in sources})==len(sources),'Duplicate copy of a source recording'
 paths={a['path'] for a in assets};assert len(paths)==len(assets),'Duplicate asset path'
 for a in assets:
  q=base/a['path'];assert q.resolve().is_relative_to(base),'Escaping asset path';assert not q.is_symlink(),'Symlink asset';assert q.is_file(),q
  assert q.stat().st_size==a['bytes'] and digest(q)==a['sha256'],q
  assert not any(x in q.parts for x in ['.cache','cache','renders','qa','history']),'Cache reference'
 tl=otio.adapters.read_from_file(str(p));external=0
 for c in tl.find_clips():
  ref=c.media_reference
  if isinstance(ref,otio.schema.ExternalReference):assert ref.target_url in paths,ref.target_url;external+=1
 layers=d['render']['layers'];duration=d['canvas']['duration_seconds']
 for l in layers:
  assert 0<=l['start']<l['end']<=duration+.05,l
  a=ids[l['asset']]
  if 'actual_duration_seconds' in a:assert l.get('source_in_seconds',0)+(l['end']-l['start'])*l.get('speed',1)<=a['actual_duration_seconds']+.07,l
 cues=[s for s in d['subtitles']['content'].splitlines() if s.startswith('Dialogue:')];assert cues,'Missing subtitles'
 # Standard timeline and extension must agree for every source cut.
 for track in list(tl.tracks)[:2]:
  clips=list(track);assert len(clips)==len(d['render']['cuts'])
  for clip,cut in zip(clips,d['render']['cuts']):
   source=ids[cut.get('source_asset','source')];assert source['role']=='source','Cut must reference a source recording'
   assert clip.media_reference.target_url==source['path'],'Cut source disagrees with timeline'
   assert abs(clip.source_range.duration.to_seconds()-cut['output_duration'])<.001
   assert abs(clip.source_range.start_time.to_seconds()-cut['source_in'])<.001
   assert abs(clip.effects[0].time_scalar-d['render']['speed'])<.0001
 return dict(project=tl.name,assets=len(assets),external_clips=external,subtitle_cues=len(cues),asset_hashes='verified',cache_dependencies=0,full_render_comparison='not_performed')
if __name__=='__main__':
 a=argparse.ArgumentParser();a.add_argument('project',nargs='+');a.add_argument('--schema',required=True);args=a.parse_args()
 for p in args.project:print(json.dumps(validate(p,args.schema),ensure_ascii=False))
