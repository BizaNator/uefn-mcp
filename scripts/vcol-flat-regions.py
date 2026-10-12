"""Colour-boundary topology extension for pinned uefn-vcol-items BAKE/MASK.
Generates a triangle subdivision plan; original geometry is interpolated, never projected.
Pixel rectangles of equal source RGB are clipped in UV space. Native consumer keeps UV1+,
normal interpolation, material IDs and collision and invokes upstream build_masks.
"""
from pathlib import Path
from PIL import Image
import json,math,argparse

def rectangles(im):
    pix=im.load();w,h=im.size;active={};out=[]
    for y in range(h):
        runs=[];x=0
        while x<w:
            x0=x;c=pix[x,y]
            while x<w and pix[x,y]==c:x+=1
            runs.append((x0,x,c))
        nxt={}
        for key in runs:nxt[key]=(active[key][0],y+1) if key in active else (y,y+1)
        for (x0,x1,c),(y0,y1) in active.items():
            if (x0,x1,c) not in nxt:out.append((x0/w,y0/h,x1/w,y1/h,c))
        active=nxt
    out.extend((x0/w,y0/h,x1/w,y1/h,c) for (x0,x1,c),(y0,y1) in active.items());return out

def area(poly):return abs(sum(poly[i][0]*poly[(i+1)%len(poly)][1]-poly[(i+1)%len(poly)][0]*poly[i][1] for i in range(len(poly)))/2)
def uv(b,tri):return [sum(b[k]*tri[k][a] for k in range(3)) for a in range(2)]
def clip(poly,tri,axis,bound,sign):
    out=[]
    for p,q in zip(poly,poly[1:]+poly[:1]):
        dp=(uv(p,tri)[axis]-bound)*sign;dq=(uv(q,tri)[axis]-bound)*sign
        pin=dp>=-1e-13;qin=dq>=-1e-13
        if pin:out.append(p)
        if pin!=qin:
            t=dp/(dp-dq);out.append([p[k]+t*(q[k]-p[k]) for k in range(3)])
    clean=[]
    for p in out:
        if not clean or max(abs(a-b) for a,b in zip(p,clean[-1]))>1e-10:clean.append(p)
    if len(clean)>1 and max(abs(a-b) for a,b in zip(clean[0],clean[-1]))<1e-10:clean.pop()
    return clean

def linear(rgb):return [v/255/12.92 if v/255<=.04045 else ((v/255+.055)/1.055)**2.4 for v in rgb]+[1.]

def plan(inp):
    assert inp.get('uv_origin')=='ue_top_left', 'expected UE top-left UV convention'
    assert len(inp['slots'])==1 and all(inp['slots'][0].get(k,'wrap')=='wrap' for k in ['address_u','address_v']), 'initial option supports one wrapping slot'
    budget=inp.get('max_output_triangles',250000)
    assert isinstance(budget,int) and 1<=budget<=1000000, 'explicit topology budget must be 1..1000000'
    im=Image.open(inp['slots'][0]['png']).convert('RGB');w,h=im.size;rects=None;out=[];report=[]
    for lod in inp['lods']:
        rows=[];maxerr=0;cutfaces=0
        for j,(vis,slot,world_area) in enumerate(lod['tris']):
            assert slot==0, 'only slot zero is supported'
            tid=lod['source_triangle_ids'][j];tri=[lod['uv0'][v] for v in vis];ta=area(tri);corners=[[1.,0,0],[0,1.,0],[0,0,1.]]
            # Imported palette faces can have tiny nonconstant UV lines. Prove every
            # covered texel has the same RGB before taking the no-cut route.
            # This is exhaustive for the small box, never a corner-only sample.
            lo=[math.floor(min(v[a] for v in tri)*[w,h][a]) for a in range(2)]
            hi=[math.floor(max(v[a] for v in tri)*[w,h][a]) for a in range(2)]
            if all(hi[a]-lo[a]<=4 for a in range(2)):
                values={im.getpixel((x%w,y%h)) for y in range(lo[1],hi[1]+1) for x in range(lo[0],hi[0]+1)}
                if len(values)==1:
                    rgb=next(iter(values));rows.append({'source_triangle':tid,'bary':corners,'color':linear(rgb),'rgb8':rgb,'area':world_area});continue
            if max(abs(v[a]-tri[0][a]) for v in tri for a in range(2))<1e-12:
                center=[sum(v[a] for v in tri)/3 for a in range(2)];rgb=im.getpixel((int((center[0]%1)*w)%w,int((center[1]%1)*h)%h));rows.append({'source_triangle':tid,'bary':corners,'color':linear(rgb),'rgb8':rgb,'area':world_area});continue
            if rects is None:rects=rectangles(im)
            mn=[min(v[a] for v in tri) for a in range(2)];mx=[max(v[a] for v in tri) for a in range(2)];sub=[];covered=0
            for tx in range(math.floor(mn[0]),math.floor(mx[0])+1):
             for ty in range(math.floor(mn[1]),math.floor(mx[1])+1):
              for x0,y0,x1,y1,rgb in rects:
                x0+=tx;x1+=tx;y0+=ty;y1+=ty
                if x1<=mn[0] or x0>mx[0] or y1<=mn[1] or y0>mx[1]:continue
                poly=corners
                for axis,bound,sign in [(0,x0,1),(0,x1,-1),(1,y0,1),(1,y1,-1)]:
                    poly=clip(poly,tri,axis,bound,sign)
                    if len(poly)<3:break
                if len(poly)<3:continue
                for k in range(1,len(poly)-1):
                    bary=[poly[0],poly[k],poly[k+1]];a=2*area([[b[1],b[2]] for b in bary])
                    if a<1e-14:continue
                    covered+=a;sub.append({'source_triangle':tid,'bary':bary,'color':linear(rgb),'rgb8':rgb,'area':world_area*a})
            assert len(rows)+len(sub)<=budget, 'flat topology budget exceeded'
            err=abs(covered-1.);maxerr=max(maxerr,err);assert err<1e-6,(tid,err,covered,ta)
            assert sub;cutfaces+=len(sub)>1;rows.extend(sub)
        out.append(rows);report.append({'source_triangles':len(lod['tris']),'output_triangles':len(rows),'added_triangles':len(rows)-len(lod['tris']),'split_source_faces':cutfaces,'max_uv_area_relative_error':maxerr,'colour_regions':len({tuple(r['rgb8']) for r in rows})})
    return {'schema':'vcol_flat_region_extension_r01','upstream_git':'2e9fbba9f1ec6718045c59920c40b9e9e6e9b740','sampling':'exact source sRGB8 texel regions, linear decoded RGB per flat face; nearest discontinuities, not bilinear gradients','lods':out,'report':report,'max_output_triangles':budget,'source_uv0':[{str(tid):[lod['uv0'][vi] for vi in tri[0]] for tid,tri in zip(lod['source_triangle_ids'],lod['tris'])} for lod in inp['lods']]}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input',type=Path,help='Pinned source UV/atlas JSON; png path is local to the planner')
    parser.add_argument('output',type=Path,help='JSON value for convert_mesh_to_vcol flatRegionPlan')
    args=parser.parse_args()
    args.output.write_text(json.dumps(plan(json.loads(args.input.read_text())),indent=2))
