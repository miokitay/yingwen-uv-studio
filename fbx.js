'use strict';
async function parseFBX(arrayBuffer){
  const bytes=new Uint8Array(arrayBuffer),dv=new DataView(arrayBuffer),decoder=new TextDecoder('utf-8');
  const header=decoder.decode(bytes.subarray(0,20));
  if(!header.startsWith('Kaydara FBX Binary'))throw Error('目前支持二进制 FBX；请在建模软件导出 Binary FBX。');
  const version=dv.getUint32(23,true),wide=version>=7500,headSize=wide?25:13;
  let cursor=27;
  function u64(at){let n=Number(dv.getBigUint64(at,true));if(!Number.isSafeInteger(n))throw Error('FBX 文件偏移过大');return n;}
  async function array(type,count,encoding,length){
    let size={f:4,d:8,i:4,l:8,b:1,c:1}[type],data=bytes.slice(cursor,cursor+length);cursor+=length;
    if(!size||count>20_000_000||length>200_000_000)throw Error('FBX 数组过大或格式不支持');
    if(encoding===1){if(typeof DecompressionStream==='undefined')throw Error('浏览器不支持 FBX 压缩数组解码，请更新 Edge / Chrome');let stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));data=new Uint8Array(await new Response(stream).arrayBuffer());}
    else if(encoding!==0)throw Error('FBX 数组压缩方式不支持');
    if(data.length<count*size)throw Error('FBX 数组不完整');
    let v=new DataView(data.buffer,data.byteOffset,data.byteLength),out=new Array(count);
    for(let i=0;i<count;i++){let off=i*size;out[i]=type==='f'?v.getFloat32(off,true):type==='d'?v.getFloat64(off,true):type==='i'?v.getInt32(off,true):type==='l'?Number(v.getBigInt64(off,true)):v.getUint8(off);}
    return out;
  }
  async function prop(){
    let type=String.fromCharCode(bytes[cursor++]);
    switch(type){
      case 'Y':{let n=dv.getInt16(cursor,true);cursor+=2;return n;}
      case 'C':return !!bytes[cursor++];
      case 'I':{let n=dv.getInt32(cursor,true);cursor+=4;return n;}
      case 'F':{let n=dv.getFloat32(cursor,true);cursor+=4;return n;}
      case 'D':{let n=dv.getFloat64(cursor,true);cursor+=8;return n;}
      case 'L':{let n=Number(dv.getBigInt64(cursor,true));cursor+=8;return n;}
      case 'S':case 'R':{let n=dv.getUint32(cursor,true);cursor+=4;let v=bytes.slice(cursor,cursor+n);cursor+=n;return type==='S'?decoder.decode(v).replace(/\u0000.*/s,''):v;}
      case 'f':case 'd':case 'i':case 'l':case 'b':case 'c':{let count=dv.getUint32(cursor,true),enc=dv.getUint32(cursor+4,true),len=dv.getUint32(cursor+8,true);cursor+=12;return await array(type,count,enc,len);}
      default:throw Error('不支持的 FBX 属性：'+type);
    }
  }
  async function node(limit,depth=0){
    if(depth>70)throw Error('FBX 层级过深');
    if(cursor+headSize>arrayBuffer.byteLength)return null;
    let end=wide?u64(cursor):dv.getUint32(cursor,true),count=wide?u64(cursor+8):dv.getUint32(cursor+4,true),nameLen=bytes[cursor+headSize-1];
    if(!end){cursor+=headSize;return null;}
    if(end>arrayBuffer.byteLength||end<=cursor||end>limit||count>100000)throw Error('FBX 节点数据损坏');
    cursor+=headSize;let name=decoder.decode(bytes.slice(cursor,cursor+nameLen));cursor+=nameLen;
    let props=[];for(let i=0;i<count;i++)props.push(await prop());
    let children=[];while(cursor<end){let child=await node(end,depth+1);if(child)children.push(child);else break;}
    cursor=end;return{name,props,children};
  }
  let roots=[];while(cursor+headSize<bytes.length){let n=await node(bytes.length);if(!n)break;roots.push(n);}
  const child=(n,name)=>n?.children.find(c=>c.name===name),children=(n,name)=>n?.children.filter(c=>c.name===name)||[];
  const objects=roots.find(n=>n.name==='Objects'),links=roots.find(n=>n.name==='Connections');
  if(!objects)throw Error('FBX 没有 Objects 节点');
  let geometries=children(objects,'Geometry').filter(g=>String(g.props[2]||'').toLowerCase()==='mesh');
  if(!geometries.length)throw Error('FBX 没有可用的网格模型');
  let models=new Map(children(objects,'Model').map(m=>[String(m.props[0]),m]));
  let geoModels=new Map(),parentModels=new Map();
  for(let c of children(links,'C')){if(c.props[0]!=='OO')continue;let a=String(c.props[1]),b=String(c.props[2]);if(geometries.some(g=>String(g.props[0])===a)&&models.has(b))geoModels.set(a,b);if(models.has(a)&&models.has(b))parentModels.set(a,b);}
  function properties(model){
    let p=child(model,'Properties70'),o={};
    for(let n of children(p,'P')){let key=n.props[0];if(['Lcl Translation','Lcl Rotation','Lcl Scaling','GeometricTranslation','GeometricRotation','GeometricScaling','PreRotation','RotationOffset','RotationPivot','ScalingOffset','ScalingPivot'].includes(key))o[key]=n.props.slice(-3).map(Number);}
    return o;
  }
  function matMul(a,b){let o=Array(16).fill(0);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)o[c*4+r]+=a[k*4+r]*b[c*4+k];return o;}
  const eye=()=>[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  function trs(t,r,s){let d=Math.PI/180,[x,y,z]=r.map(v=>v*d),cx=Math.cos(x),sx=Math.sin(x),cy=Math.cos(y),sy=Math.sin(y),cz=Math.cos(z),sz=Math.sin(z);return[(cy*cz)*s[0],(sx*sy*cz+cx*sz)*s[0],(-cx*sy*cz+sx*sz)*s[0],0,(-cy*sz)*s[1],(-sx*sy*sz+cx*cz)*s[1],(cx*sy*sz+sx*cz)*s[1],0,sy*s[2],-sx*cy*s[2],cx*cy*s[2],0,...t,1];}
  function world(id,seen=new Set()){if(!id||seen.has(id))return eye();seen.add(id);let model=models.get(id);if(!model)return eye();let p=properties(model),local=trs(p['Lcl Translation']||[0,0,0],p['Lcl Rotation']||[0,0,0],p['Lcl Scaling']||[1,1,1]);let parent=parentModels.get(id);return parent?matMul(world(parent,seen),local):local;}
  let out={p:[],uv:[]};
  for(let geo of geometries){
    let verts=child(geo,'Vertices')?.props[0],polys=child(geo,'PolygonVertexIndex')?.props[0];
    if(!Array.isArray(verts)||!Array.isArray(polys))continue;
    let layers=children(geo,'LayerElementUV'),layer=layers.find(l=>child(l,'UV')&&child(l,'UVIndex'))||layers.find(l=>child(l,'UV'));
    if(!layer)throw Error('FBX 网格缺少 UV：'+String(geo.props[1]||''));
    let coords=child(layer,'UV')?.props[0],indexes=child(layer,'UVIndex')?.props[0],mapping=child(layer,'MappingInformationType')?.props[0]||'ByPolygonVertex',reference=child(layer,'ReferenceInformationType')?.props[0]||'Direct';
    if(!Array.isArray(coords))throw Error('FBX UV 数组无效');
    let modelId=geoModels.get(String(geo.props[0])),p=models.get(modelId),props=p?properties(p):{};
    let transform=matMul(world(modelId),trs(props.GeometricTranslation||[0,0,0],props.GeometricRotation||[0,0,0],props.GeometricScaling||[1,1,1]));
    let polygon=[],polygonNumber=0;
    for(let pi=0;pi<polys.length;pi++){
      let raw=polys[pi],end=raw<0,vi=end?-raw-1:raw;
      let slot=mapping==='ByVertice'||mapping==='ByVertex'?vi:mapping==='ByPolygon'?polygonNumber:mapping==='AllSame'?0:pi;
      let ti=reference==='IndexToDirect'||reference==='Index'?indexes?.[slot]:slot;
      if(!Number.isInteger(vi)||!Number.isInteger(ti)||!Number.isFinite(coords[ti*2])||!Number.isFinite(verts[vi*3]))throw Error('FBX 网格索引或 UV 无效');
      polygon.push({vi,ti});
      if(end){
        for(let j=1;j<polygon.length-1;j++)for(let v of [polygon[0],polygon[j],polygon[j+1]]){
          let x=verts[v.vi*3],y=verts[v.vi*3+1],z=verts[v.vi*3+2],m=transform;
          out.p.push(m[0]*x+m[4]*y+m[8]*z+m[12],m[1]*x+m[5]*y+m[9]*z+m[13],m[2]*x+m[6]*y+m[10]*z+m[14]);
          out.uv.push(coords[v.ti*2],coords[v.ti*2+1]);
        }
        polygon=[];polygonNumber++;
      }
    }
  }
  if(!out.p.length)throw Error('FBX 网格没有可预览的三角面');
  return out;
}
window.parseFBX=parseFBX;
