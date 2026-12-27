#!/usr/bin/env python3
"""核对创作者中心的逐日、区间数据（官方导出或页面上看到的数），整理成自媒体数据库的记录（JSONL，交给 interaction_store.py ingest）。

Input: {reports:[{platform,name,observedAt,sourceUrl,timezone,complete:true,
rows:[{start:'YYYY-MM-DD',end:'YYYY-MM-DD',metrics:{view_count:123}}]}],end:'YYYY-MM-DD'}.
Use visible official statistics or an official export. No notification/inbox access.
"""
import argparse
import hashlib
from datetime import date, datetime, timedelta, timezone as utc_timezone
import json
import csv
import io
import zipfile
import math
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlparse
from zoneinfo import ZoneInfo
import sys

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


HOSTS={'youtube':('studio.youtube.com',),'tiktok':('tiktok.com','www.tiktok.com'),'x':('x.com','analytics.x.com'),'douyin':('creator.douyin.com',),'xiaohongshu':('creator.xiaohongshu.com',),'bilibili':('member.bilibili.com',),'weibo':('weibo.com','data.weibo.com'),'wechat':('channels.weixin.qq.com',),'github':('github.com',)}
LABELS={'view_count':'播放','like_count':'点赞','comment_count':'评论','favorite_count':'收藏','share_count':'分享'}

def normalize(data):
    platforms={};latest=None
    for report in data.get('reports',[]):
        source=report['platform'];url=urlparse(report['sourceUrl'])
        if source not in HOSTS or url.scheme!='https' or url.hostname not in HOSTS[source] or url.username or url.password:
            raise ValueError('Expected official Creator Center URL for '+source)
        if report.get('complete') is not True:raise ValueError('Unfinished reporting periods cannot be published')
        timezone=None if report['timezone']=='platform-local' else ZoneInfo(report['timezone']);observed=datetime.fromisoformat(report['observedAt'].replace('Z','+00:00'))
        if observed.tzinfo is None:raise ValueError('Observation requires timezone')
        p=platforms.setdefault(source,dict(id=source,name=report['name'],activity=[]))
        p['updatedAt']=max(p.get('updatedAt',''),report['observedAt'])
        for row in report['rows']:
            start,end=date.fromisoformat(row['start']),date.fromisoformat(row['end'])
            # Unknown platform timezone stays explicit; leave an extra safety day at the boundary.
            today=observed.astimezone(timezone).date() if timezone else observed.astimezone(utc_timezone.utc).date()-timedelta(days=1)
            # An official dated export/calendar can explicitly confirm yesterday
            # is closed even when the platform's IANA timezone is undisclosed.
            # Keep the timezone unknown; never infer UTC from the export filename.
            confirmed=report.get('completedThrough')
            if timezone is None and confirmed and str(report.get('completionEvidence','')).strip():
                through=date.fromisoformat(confirmed)
                if through>=observed.astimezone(utc_timezone.utc).date():
                    raise ValueError('Completion evidence cannot authorize current/future UTC dates')
                today=max(today,through+timedelta(days=1))
            if start>end or end>=today:raise ValueError('Require complete past reporting days')
            latest=max(latest or end,end)
            for name,value in row['metrics'].items():
                if name not in LABELS:raise ValueError('Unsupported activity metric: '+name)
                # Explicitly missing is not zero. Never interpret a blank export cell as zero.
                if value is None:continue
                if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or value<0:raise ValueError('Invalid activity value')
                display=row.get('displays',{}).get(name,'')
                p['activity'].append(dict(name=name,label=LABELS[name],value=value,display=display,unit='count',period=f'{start}—{end}',observedAt=report['observedAt'],basis=report.get('basis','account'),sourceUrl=url._replace(query='',fragment='').geturl(),window=dict(start=str(start),end=str(end),verified=True,complete=True,timezone=report['timezone'])))
    result=dict(platforms=list(platforms.values()),videos=[])
    if data.get('end'):
        end=date.fromisoformat(data['end'])
        if not latest or end>latest:raise ValueError('Requested cutoff has no reported evidence')
        result['activityWindow']=dict(start=str(end-timedelta(days=6)),end=str(end),label='最近七个完整统计日')
    return result

def tiktok_export(path,start,end,observed_at,timezone='platform-local'):
    start,end=date.fromisoformat(start),date.fromisoformat(end)
    if start>end or (end-start).days>365:raise ValueError('Invalid export period')
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as archive:
            names=[n for n in archive.namelist() if n.lower().endswith('overview.csv')]
            if len(names)!=1 or archive.getinfo(names[0]).file_size>8*1024*1024:raise ValueError('Expected one bounded Overview.csv')
            text=archive.read(names[0]).decode('utf-8-sig')
    else:text=Path(path).read_text(encoding='utf-8-sig')
    months=['January','February','March','April','May','June','July','August','September','October','November','December']
    expected={};at=start
    while at<=end:
        expected[at.isoformat()]=[at]
        # 区间首尾月日相同时一个「月 日」对应两天，按行的先后依次认
        expected.setdefault(f'{months[at.month-1]} {at.day}',[]).append(at)
        at+=timedelta(days=1)
    rows=[];seen=set();columns={'Video Views':'view_count','Likes':'like_count','Comments':'comment_count','Shares':'share_count'}
    reader=csv.DictReader(io.StringIO(text))
    if not reader.fieldnames or 'Date' not in reader.fieldnames:raise ValueError('Missing Date column')
    for row in reader:
        day=next((d for d in expected.get(row['Date'].strip(),[]) if d not in seen),None)
        if day is None:raise ValueError('Unexpected or duplicate date in TikTok export')
        seen.add(day);metrics={}
        for column,name in columns.items():
            raw=(row.get(column) or '').strip()
            if raw in ('','--','—'):continue
            # Exports contain exact counts. Do not parse K/万 into falsely precise integers.
            compact=raw.replace(',','')
            if not compact.isdigit():raise ValueError('Invalid exact count in TikTok export')
            metrics[name]=int(compact)
        rows.append(dict(start=str(day),end=str(day),metrics=metrics))
    if len(seen)!=(end-start).days+1:raise ValueError('Export has missing reporting days')
    return dict(reports=[dict(platform='tiktok',name='TikTok',sourceUrl='https://www.tiktok.com/tiktokstudio/analytics',observedAt=observed_at,timezone=timezone,complete=True,rows=rows)])

def creator_export(path,source,observed_at,timezone='platform-local'):
    """Read official Douyin XLSX, Bilibili CSV and YouTube ZIP by column names."""
    if source=='douyin':
        ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
        with zipfile.ZipFile(path) as archive:
            if sum(i.file_size for i in archive.infolist())>16*1024*1024:raise ValueError('Export too large')
            strings=[''.join(e.itertext()) for e in ET.fromstring(archive.read('xl/sharedStrings.xml')).findall('s:si',ns)] if 'xl/sharedStrings.xml' in archive.namelist() else []
            root=ET.fromstring(archive.read('xl/worksheets/sheet1.xml'));table=[]
            for row in root.findall('.//s:row',ns):
                cells={}
                for cell in row.findall('s:c',ns):
                    letters=''.join(c for c in cell.get('r','') if c.isalpha());index=0
                    for c in letters:index=index*26+ord(c)-64
                    val=cell.find('s:v',ns);raw=val.text if val is not None else ''.join(cell.itertext())
                    cells[index-1]=strings[int(raw)] if cell.get('t')=='s' else raw
                table.append([cells.get(i,'') for i in range(max(cells,default=-1)+1)])
        if not table:raise ValueError('Empty export')
        rows=[dict(zip(table[0],r)) for r in table[1:]]
        columns={'总播放量':'view_count','总点赞量':'like_count','总评论量':'comment_count','总分享量':'share_count'};date_column='日期'
        name,url='抖音','https://creator.douyin.com/creator-micro/data-center/operation'
        headers=table[0]
    elif source=='bilibili':
        text=Path(path).read_text(encoding='utf-8-sig');reader=csv.DictReader(io.StringIO(text));rows=list(reader);headers=reader.fieldnames or []
        columns={'播放量':'view_count','点赞':'like_count','评论':'comment_count','收藏':'favorite_count','分享':'share_count'};date_column='时间'
        name,url='哔哩哔哩','https://member.bilibili.com/platform/data-up/video'
    elif source=='youtube':
        with zipfile.ZipFile(path) as archive:
            names=[n for n in archive.namelist() if n.lower().endswith('table data.csv')]
            if len(names)!=1 or archive.getinfo(names[0]).file_size>8*1024*1024:raise ValueError('Expected bounded YouTube Table data.csv')
            reader=csv.DictReader(io.StringIO(archive.read(names[0]).decode('utf-8-sig')));rows=list(reader);headers=reader.fieldnames or []
        columns={'Views':'view_count','Likes':'like_count','Comments added':'comment_count','Shares':'share_count'};date_column='Date'
        name,url='YouTube','https://studio.youtube.com/'
        # Table data omits all-zero dates, while the selected chart's Totals.csv
        # explicitly reports them. Only import the named metric actually present
        # in that file; absence in Table data alone remains insufficient for zero.
        with zipfile.ZipFile(path) as archive:
            if 'Totals.csv' in archive.namelist():
                if archive.getinfo('Totals.csv').file_size>8*1024*1024:raise ValueError('YouTube totals too large')
                totals=csv.DictReader(io.StringIO(archive.read('Totals.csv').decode('utf-8-sig')))
                by_date={r.get('Date'):r for r in rows if r.get('Date')!='Total'}
                seen_totals=set()
                for total in totals:
                    day=total.get('Date')
                    if not day or day=='Total':continue
                    date.fromisoformat(day)
                    if day in seen_totals:raise ValueError('Duplicate YouTube totals date')
                    seen_totals.add(day)
                    target=by_date.get(day)
                    for column in columns:
                        value=(total.get(column) or '').strip()
                        if value in ('','--','—'):continue
                        if target is not None and column in target:
                            before=(target.get(column) or '').strip()
                            # An explicitly blank table cell is pending, even if
                            # the chart defaults to 0; never upgrade it to known.
                            if before in ('','--','—'):continue
                            if before!=value:raise ValueError('YouTube table and chart disagree for '+day+' '+column)
                        else:
                            if target is None:
                                target={'Date':day};rows.append(target);by_date[day]=target
                            target[column]=value
    else:raise ValueError('Unsupported export source')
    if date_column not in headers or any(c not in headers for c in columns):raise ValueError('Export columns do not match official account activity schema')
    result=[];seen=set()
    for row in rows:
        raw=(row.get(date_column) or '').strip()
        if (source=='bilibili' and raw=='累计') or (source=='youtube' and raw=='Total'):continue
        day=date.fromisoformat(raw.replace('/','-'))
        if day in seen:raise ValueError('Duplicate export date')
        seen.add(day);metrics={};unavailable={}
        for column,key in columns.items():
            raw=(row.get(column) or '').strip()
            if raw in ('','--','—'):continue
            if source in ('bilibili','douyin') and raw.startswith('-') and raw[1:].isdigit():
                unavailable[key]=dict(reported=int(raw),reason='平台报告负净变化，不能作为非负新增活动计数')
                continue
            if not raw.replace(',','').isdigit():raise ValueError('Expected exact count for '+column)
            metrics[key]=int(raw.replace(',',''))
        item=dict(start=str(day),end=str(day),metrics=metrics)
        if unavailable:item['unavailableMetrics']=unavailable
        result.append(item)
    # YouTube can omit entire dates and leave recent interaction fields blank.
    # Preserve those gaps; unlike a requested complete CSV range, never invent 0.
    if not seen or (source!='youtube' and len(seen)!=(max(seen)-min(seen)).days+1):raise ValueError('Export has missing reporting dates')
    return dict(reports=[dict(platform=source,name=name,sourceUrl=url,observedAt=observed_at,timezone=timezone,complete=True,rows=result)])

def records(result):
    """核对过的逐日数 → interaction_store.py 的 metric 记录：挂在账号（self）下，每个统计区间一个主体（self:period:<区间指纹>），重复导入同一区间不会多出行。"""
    rows=[]
    for p in result['platforms']:
        for m in p['activity']:
            w=m['window'];scope=json.dumps([m['period'],w['start'],w['end'],w['timezone'],m.get('basis','account')],ensure_ascii=False)
            rows.append(dict(record_type='metric',source=p['id'],account_key=p.get('account') or 'me',subject_kind='account',
                subject_external_id='self:period:'+hashlib.sha256(scope.encode()).hexdigest()[:16],metric_name=m['name'],value=m['value'],observed_at=m['observedAt'],
                raw=dict(label=m['label'],unit=m['unit'],period=m['period'],display=m.get('display') or None,period_start=w['start'],period_end=w['end'],
                    window_verified=True,period_timezone=w['timezone'],period_complete=True,source_url=m['sourceUrl'],basis=m.get('basis','account'))))
    return rows

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('input',type=Path);parser.add_argument('output',type=Path);parser.add_argument('--format',choices=['json','tiktok-export','douyin-export','bilibili-export','youtube-export'],default='json');parser.add_argument('--start');parser.add_argument('--end');parser.add_argument('--observed-at');parser.add_argument('--timezone',default='platform-local');parser.add_argument('--completed-through');parser.add_argument('--completion-evidence');args=parser.parse_args()
    if args.format=='tiktok-export' and not all([args.start,args.end,args.observed_at]):parser.error('TikTok export requires --start, --end and --observed-at')
    if args.format=='tiktok-export':raw=tiktok_export(args.input,args.start,args.end,args.observed_at,args.timezone)
    elif args.format in ('douyin-export','bilibili-export','youtube-export'):
        if not args.observed_at:parser.error('Official export requires --observed-at')
        raw=creator_export(args.input,args.format.split('-')[0],args.observed_at,args.timezone)
    else:raw=json.loads(args.input.read_text(encoding='utf-8'))
    if args.format not in ('json','tiktok-export') and (args.start or args.end):
        if not args.start or not args.end or date.fromisoformat(args.start)>date.fromisoformat(args.end):parser.error('Expected valid --start and --end together')
        for report in raw['reports']:
            report['rows']=[r for r in report['rows'] if args.start<=r['start']<=r['end']<=args.end]
            if not report['rows']:parser.error('No export rows in requested range')
    if args.completed_through or args.completion_evidence:
        if not args.completed_through or not args.completion_evidence:parser.error('Completion date and official evidence are both required')
        for report in raw.get('reports',[]):report.update(completedThrough=args.completed_through,completionEvidence=args.completion_evidence)
    if args.format!='json':
        args.output.parent.mkdir(parents=True,exist_ok=True)
        args.output.with_suffix('.raw.json').write_text(json.dumps(raw,ensure_ascii=False,indent=2)+'\n', encoding='utf-8')
    result=normalize(raw);rows=records(result)
    args.output.parent.mkdir(parents=True,exist_ok=True);args.output.write_text(''.join(json.dumps(r,ensure_ascii=False,allow_nan=False)+'\n' for r in rows), encoding='utf-8')
    print(json.dumps(dict(platforms=len(result['platforms']),metrics=len(rows))))

if __name__=='__main__':main()
