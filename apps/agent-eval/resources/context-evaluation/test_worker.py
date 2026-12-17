import subprocess
import tempfile
from pathlib import Path
import unittest
from worker import calculate

class BaselineTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(); self.repo=Path(self.temp.name)
  def git(*args): return subprocess.check_output(['git','-C',str(self.repo),*args]).decode().strip()
  git('init','-q');git('config','user.email','test@example.com');git('config','user.name','Test')
  (self.repo/'a.py').write_text('original = 1\nsecond = 2\n')
  git('add','a.py');git('commit','-qm','baseline');self.commit=git('rev-parse','HEAD')
  (self.repo/'a.py').write_text('modified = 999\n')
 def tearDown(self): self.temp.cleanup()
 def data(self,text='original = 1',line=1):
  return {'config':{'repository':str(self.repo),'baseCommit':self.commit,'workspaceRoot':'/agent','instanceId':'test','goldContext':[{'file':'a.py','start_line':1,'end_line':2}]},'messages':[
   {'content':[{'type':'tool_use','id':'call1','name':'read_files','input':{}}]},
   {'content':[{'type':'tool_result','tool_use_id':'call1','content':[{'query':'/agent/a.py','result':f'{line} | {text}','success':True}]}]}]}
 def test_uses_commit_not_modified_worktree(self):
  result=calculate(self.data()); self.assertEqual(result['metrics']['line']['coverage'],.5)
  self.assertEqual((self.repo/'a.py').read_text(),'modified = 999\n')
 def test_changed_content_has_no_line_score(self):
  result=calculate(self.data('modified = 999'));self.assertIsNone(result['metrics']['line']);self.assertEqual(result['metrics']['file']['coverage'],1)
 def test_mixed_ranges_keep_only_original_lines(self):
  data=self.data()
  data['messages'][1]['content'][0]['content'][0]['result'] += '\n2 | modified'
  result=calculate(data)
  self.assertEqual(result['metrics']['line']['coverage'],.5)
  self.assertEqual(result['metrics']['line']['pred_size'],1)
  self.assertEqual(result['conversion']['excluded_ranges'][0]['ranges'],[{'start':2,'end':2}])
  self.assertEqual(result['trajectory']['auc_coverage']['line'],.5)
 def test_invalid_commit_rejected(self):
  data=self.data();data['config']['baseCommit']='HEAD'
  with self.assertRaises(ValueError):calculate(data)
 def test_invalid_gold_rejected(self):
  data=self.data();data['config']['goldContext'][0]['end_line']=20
  with self.assertRaises(ValueError):calculate(data)
 def test_missing_gold_rejected(self):
  data=self.data();data['config']['goldContext']=None
  with self.assertRaises(ValueError):calculate(data)
if __name__=='__main__':unittest.main()
