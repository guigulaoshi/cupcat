import copy,hashlib,json,unittest
from check_speech_boundaries import audit

class ProtectionTests(unittest.TestCase):
    def setUp(self):
        self.doc={'revision':2,'clips':[{'id':'a','mediaId':'m','start':1/30,'in':.22,'duration':6.88-1/30,'props':{'speed':1.04}}, {'id':'b','mediaId':'m','start':6.88,'in':14.84,'duration':2,'props':{'speed':1.04}}]}
        self.ledger={'revision':2,'requiredClipIds':['a'],'boundaries':[{'clipId':'a','sourceMediaId':'m','protectedSourceIn':.42,'protectedSourceOut':7.34,'rationale':'source vowel and nasal tail; original comparison','listening':{'status':'pending'}}]}
    def test_old_cut_loses_protected_tail_even_if_asr_recognizes_word(self):
        self.doc['clips'][0]['duration']=6.8-1/30
        self.assertEqual(audit(self.doc,self.ledger)['configurationStatus'],'failed')
    def test_restored_handle_passes_geometry_but_remains_unheard(self):
        r=audit(self.doc,self.ledger);self.assertEqual(r['configurationStatus'],'passed');self.assertEqual(r['status'],'pending')
    def test_changed_revision_or_source_does_not_reuse_evidence(self):
        self.ledger['revision']=1;self.assertEqual(audit(self.doc,self.ledger)['status'],'failed')
        self.ledger['revision']=2;self.doc['clips'][0]['mediaId']='other';self.assertEqual(audit(self.doc,self.ledger)['status'],'failed')
    def receipt(self):
        c=self.doc['clips'][0]
        self.ledger['boundaries'][0]['listening']={'status':'passed','handles':{'sourceIn':c['in'],'sourceOut':c['in']+c['duration']*1.04,'timelineStart':c['start'],'duration':c['duration']},'evidence':'specific comparison record','documentSha256':hashlib.sha256(json.dumps(self.doc,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()}
    def test_review_is_invalidated_by_neighbor_change(self):
        self.receipt();self.assertEqual(audit(self.doc,self.ledger)['status'],'passed')
        self.doc['clips'][1]['in']+=.1;self.assertEqual(audit(self.doc,self.ledger)['status'],'pending')
    def test_missing_required_boundary_fails(self):
        self.ledger['requiredClipIds'].append('b');self.assertEqual(audit(self.doc,self.ledger)['status'],'failed')

if __name__=='__main__':unittest.main()
