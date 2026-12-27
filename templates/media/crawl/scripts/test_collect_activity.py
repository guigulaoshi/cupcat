import unittest
from collect_activity import normalize, records, tiktok_export, creator_export
import subprocess, sys, sqlite3, json
import zipfile
from pathlib import Path
import tempfile

class ActivityEvidence(unittest.TestCase):
    def report(self):
        return dict(platform='youtube',name='YouTube',observedAt='2026-10-23T09:00:00-07:00',sourceUrl='https://studio.youtube.com/',timezone='America/Los_Angeles',complete=True,rows=[dict(start='2026-10-21',end='2026-10-21',metrics=dict(view_count=0,like_count=None))])
    def test_zero_and_missing(self):
        d=normalize(dict(reports=[self.report()],end='2026-10-21'));m=d['platforms'][0]['activity'];self.assertEqual(len(m),1);self.assertEqual(m[0]['value'],0);self.assertEqual(m[0]['window']['timezone'],'America/Los_Angeles')
    def test_invalid_evidence(self):
        for key,value in [('complete',False),('sourceUrl','https://untrusted.test'),('observedAt','2026-10-23T10:00:00'),('timezone','Fake/Zone')]:
            r=self.report();r[key]=value
            with self.assertRaises(Exception):normalize(dict(reports=[r]))
    def test_current_day_and_negative_are_rejected(self):
        for row in [dict(start='2026-10-23',end='2026-10-23',metrics=dict(view_count=10)),dict(start='2026-10-21',end='2026-10-21',metrics=dict(view_count=-1))]:
            r=self.report();r['rows']=[row]
            with self.assertRaises(ValueError):normalize(dict(reports=[r]))
    def test_tiktok_csv_preserves_exact_values_and_rejects_missing_days(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'Overview.csv';path.write_text('Date,Video Views,Likes,Comments,Shares\nOctober 20,1542,47,4,7\nOctober 21,821,18,3,2\n', encoding='utf-8')
            raw=tiktok_export(path,'2026-10-20','2026-10-21','2026-10-23T10:30:00-07:00')
            evidence=normalize(raw);self.assertEqual(evidence['platforms'][0]['activity'][0]['value'],1542)
            self.assertEqual(evidence['platforms'][0]['activity'][0]['window']['timezone'],'platform-local')
            with self.assertRaises(ValueError):tiktok_export(path,'2026-10-19','2026-10-21','2026-10-23T10:30:00-07:00')
    def test_tiktok_export_full_year_with_same_month_day_at_both_ends(self):
        from datetime import date, timedelta
        start,end=date(2025,1,1),date(2026,1,1);days=[start+timedelta(days=i) for i in range((end-start).days+1)]
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'Overview.csv';path.write_text('Date,Video Views\n'+''.join(f"{d.strftime('%B')} {d.day},{i}\n" for i,d in enumerate(days)), encoding='utf-8')
            rows=tiktok_export(path,str(start),str(end),'2026-01-03T10:30:00-07:00')['reports'][0]['rows']
            self.assertEqual([rows[0]['start'],rows[-1]['start']],['2025-01-01','2026-01-01'])
    def test_unknown_timezone_keeps_a_conservative_reporting_day_boundary(self):
        r=self.report();r['timezone']='platform-local';r['rows'][0]['start']=r['rows'][0]['end']='2026-10-22'
        with self.assertRaises(ValueError):normalize(dict(reports=[r]))
    def test_distinct_daily_evidence(self):
        r=self.report();r['rows']*=2;d=normalize(dict(reports=[r]));self.assertEqual(len(d['platforms'][0]['activity']),2)

    def test_official_completion_evidence_without_inventing_a_timezone(self):
        r=self.report();r['timezone']='platform-local';r['rows'][0]['start']=r['rows'][0]['end']='2026-10-22'
        r['completedThrough']='2026-10-22';r['completionEvidence']='Official calendar disables October 23; dated export ends October 22'
        self.assertEqual(normalize(dict(reports=[r]))['platforms'][0]['activity'][0]['window']['timezone'],'platform-local')
        r['completedThrough']='2026-10-23'
        with self.assertRaises(ValueError):normalize(dict(reports=[r]))
        r['completedThrough']='2026-10-22';r.pop('completionEvidence')
        with self.assertRaises(ValueError):normalize(dict(reports=[r]))

    def test_bilibili_export_skips_total_and_maps_reordered_columns(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'official.csv';p.write_text('时间,评论,分享,播放量,收藏,点赞\n累计,30,40,1000,50,60\n2026/10/21,3,4,100,5,6\n2026/10/22,7,8,200,9,10\n', encoding='utf-8')
            rows=creator_export(p,'bilibili','2026-10-24T10:00:00-07:00','Asia/Shanghai')['reports'][0]['rows']
            self.assertEqual(len(rows),2);self.assertEqual(rows[0]['metrics']['comment_count'],3);self.assertEqual(rows[0]['metrics']['share_count'],4)
            p.write_text(p.read_text(encoding='utf-8').replace('2026/10/22','2026/10/23'), encoding='utf-8')
            with self.assertRaises(ValueError):creator_export(p,'bilibili','2026-10-24T10:00:00-07:00')

    def test_douyin_xlsx_maps_headers_and_rejects_wrong_report_type(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'official.xlsx'
            def save(headers):
                table=[headers,['2026-10-21','7','100','8','9']]
                xml='<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
                for n,row in enumerate(table,1):
                    xml+='<row>'+''.join('<c r="'+chr(65+i)+str(n)+'" t="inlineStr"><is><t>'+v+'</t></is></c>' for i,v in enumerate(row))+'</row>'
                with zipfile.ZipFile(p,'w') as z:z.writestr('xl/worksheets/sheet1.xml',xml+'</sheetData></worksheet>')
            save(['日期','总评论量','总播放量','总分享量','总点赞量'])
            row=creator_export(p,'douyin','2026-10-24T10:00:00-07:00')['reports'][0]['rows'][0]
            self.assertEqual(row['metrics'],dict(comment_count=7,view_count=100,share_count=8,like_count=9))
            save(['日期','总粉丝量','总播放量','总分享量','总点赞量'])
            with self.assertRaises(ValueError):creator_export(p,'douyin','2026-10-24T10:00:00-07:00')

    def test_youtube_export_keeps_missing_days_and_missing_metric_fields(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'export.zip'
            with zipfile.ZipFile(p,'w') as z:z.writestr('Table data.csv','Date,Shares,Comments added,Likes,Views\nTotal,1,1,0,8\n2026-10-21,0,1,0,2\n2026-10-23,,,,6\n')
            rows=creator_export(p,'youtube','2026-10-24T10:00:00-07:00')['reports'][0]['rows']
            self.assertEqual(len(rows),2);self.assertEqual(rows[0]['metrics']['comment_count'],1)
            self.assertEqual(rows[1]['metrics'],{'view_count':6})

    def test_negative_bilibili_adjustment_is_a_gap_not_zero_or_negative_activity(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'official.csv';p.write_text('时间,评论,分享,播放量,收藏,点赞\n2026/10/21,-19,4,100,5,6\n', encoding='utf-8')
            row=creator_export(p,'bilibili','2026-10-24T10:00:00-07:00')['reports'][0]['rows'][0]
            self.assertNotIn('comment_count',row['metrics'])
            self.assertEqual(row['unavailableMetrics']['comment_count']['reported'],-19)

    def test_youtube_chart_can_supply_an_explicit_zero_but_not_overwrite_pending_cells(self):
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/'export.zip'
            with zipfile.ZipFile(p,'w') as z:
                z.writestr('Table data.csv','Date,Shares,Comments added,Likes,Views\n2026-10-21,0,1,0,2\n2026-10-23,,,,6\n')
                z.writestr('Totals.csv','Date,Likes\n2026-10-21,0\n2026-10-22,0\n2026-10-23,0\n')
            rows={r['start']:r['metrics'] for r in creator_export(p,'youtube','2026-10-24T11:00:00-07:00')['reports'][0]['rows']}
            self.assertEqual(rows['2026-10-22'],{'like_count':0})
            self.assertEqual(rows['2026-10-23'],{'view_count':6})
            with zipfile.ZipFile(p,'w') as z:
                z.writestr('Table data.csv','Date,Shares,Comments added,Likes,Views\n2026-10-21,0,1,0,2\n')
                z.writestr('Totals.csv','Date,Views\n2026-10-21,9\n')
            with self.assertRaises(ValueError):creator_export(p,'youtube','2026-10-24T11:00:00-07:00')

    def test_daily_numbers_land_in_the_database_once_per_day(self):
        # 导出的逐日数进库：每天一行、带上是哪一天；同一份导出再导一次不多出行
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'Overview.csv';path.write_text('Date,Video Views,Likes,Comments,Shares\nOctober 20,1542,47,4,7\nOctober 21,821,18,3,2\n', encoding='utf-8')
            rows=records(normalize(tiktok_export(path,'2026-10-20','2026-10-21','2026-10-23T10:30:00-07:00')))
            jsonl=Path(folder)/'r.jsonl';jsonl.write_text(''.join(json.dumps(r,ensure_ascii=False)+'\n' for r in rows), encoding='utf-8')
            db=Path(folder)/'db.sqlite3';store=Path(__file__).with_name('interaction_store.py')
            for _ in range(2):subprocess.run([sys.executable,str(store),'--db',str(db),'ingest','--input',str(jsonl)],check=True,capture_output=True)
            con=sqlite3.connect(db)
            got=con.execute("SELECT m.name,m.value,json_extract(m.raw_json,'$.period_start') FROM metrics m WHERE m.subject_id LIKE 'self:period:%' ORDER BY 3,1").fetchall()
            con.close()
        self.assertEqual(len(got),8)
        self.assertIn(('view_count',1542,'2026-10-20'),got);self.assertIn(('view_count',821,'2026-10-21'),got)

if __name__=='__main__':unittest.main()
