import importlib.util,tempfile,unittest
from pathlib import Path
from PIL import Image
spec=importlib.util.spec_from_file_location('planner',Path(__file__).parents[1]/'scripts/vcol-flat-regions.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Regions(unittest.TestCase):
 def test_crossing_boundary_is_flat_and_conserves_area(self):
  with tempfile.TemporaryDirectory() as td:
   p=Path(td)/'two.png';im=Image.new('RGB',(2,1));im.putdata([(255,0,0),(0,0,255)]);im.save(p)
   inp={'uv_origin':'ue_top_left','slots':[{'png':str(p)}],'lods':[{'uv0':[[0,0],[1,0],[0,1]],'tris':[[[0,1,2],0,.5]],'source_triangle_ids':[0]}]}
   plan=m.plan(inp);rows=plan['lods'][0]
   self.assertEqual(len(rows),3);self.assertAlmostEqual(sum(r['area'] for r in rows),.5)
   self.assertEqual({tuple(r['rgb8']) for r in rows},{(255,0,0),(0,0,255)})
   self.assertEqual(plan['source_uv0'][0]['0'],inp['lods'][0]['uv0'])
   inp['lods'][0]['uv0']=[[0,0],[1,0],[.5,0]]
   line=m.plan(inp);self.assertEqual(len(line['lods'][0]),2)
   self.assertAlmostEqual(sum(r['area'] for r in line['lods'][0]),.5)
   self.assertEqual({tuple(r['rgb8']) for r in line['lods'][0]},{(255,0,0),(0,0,255)})
   inp['max_output_triangles']=1
   with self.assertRaisesRegex(AssertionError,'budget'):m.plan(inp)
 def test_tiny_nonconstant_uv_line_proves_uniform_texels(self):
  with tempfile.TemporaryDirectory() as td:
   p=Path(td)/'atlas.png';Image.new('RGB',(16,16),(60,80,100)).save(p)
   d={'uv_origin':'ue_top_left','slots':[{'png':str(p)}],'lods':[{'uv0':[[.1,.2],[.1,.200002],[.1,.200003]],'tris':[[[0,1,2],0,2]],'source_triangle_ids':[7]}]}
   plan=m.plan(d);self.assertEqual(len(plan['lods'][0]),1);self.assertEqual(plan['lods'][0][0]['source_triangle'],7)
   self.assertEqual(plan['source_uv0'][0]['7'],d['lods'][0]['uv0'])
 def test_constant_uv_needs_no_new_faces(self):
  with tempfile.TemporaryDirectory() as td:
   p=Path(td)/'one.png';Image.new('RGB',(1,1),(64,128,255)).save(p)
   d={'uv_origin':'ue_top_left','slots':[{'png':str(p)}],'lods':[{'uv0':[[.2,.2]]*3,'tris':[[[0,1,2],0,2]],'source_triangle_ids':[4]}]}
   plan=m.plan(d);self.assertEqual(plan['report'][0]['added_triangles'],0);self.assertEqual(plan['lods'][0][0]['area'],2)
if __name__=='__main__':unittest.main()
