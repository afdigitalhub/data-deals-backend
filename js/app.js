
(function(){
  var GAP=4000;
  document.querySelectorAll('[data-rot]').forEach(function(box){
    var imgs=[].slice.call(box.querySelectorAll('img')),segs=box.querySelector('.segs'),i=0,t=null,btns=[];
    imgs.forEach(function(_,n){var b=document.createElement('button');b.type='button';b.setAttribute('aria-label','Show photo '+(n+1));b.innerHTML='<i></i>';b.onclick=function(){go(n,true)};segs.appendChild(b);btns.push(b)});
    function show(n){
      i=n;
      imgs.forEach(function(im,k){im.classList.toggle('on',k===n)});
      btns.forEach(function(b,k){b.classList.remove('run');b.classList.toggle('done',k<n);});
      void box.offsetWidth; btns[n].classList.add('run');
    }
    function next(){show((i+1)%imgs.length)}
    function start(){stop();t=setInterval(next,GAP)}
    function stop(){if(t){clearInterval(t);t=null}}
    function go(n){show(n);start()}
    box.addEventListener('mouseenter',function(){box.classList.add('paused');stop()});
    box.addEventListener('mouseleave',function(){box.classList.remove('paused');show(i);start()});
    document.addEventListener('visibilitychange',function(){document.hidden?stop():(show(i),start())});
    show(0);start();
  });
  var c=document.getElementById('copy');
  c.addEventListener('click',function(){
    var mail='hizroyalliltempo@gmail.com';
    function ok(){c.textContent='Email copied';setTimeout(function(){c.textContent='Copy email'},2000)}
    try{navigator.clipboard.writeText(mail).then(ok,function(){c.textContent=mail})}catch(e){c.textContent=mail}
  });
})();


(function(){
  var box=document.getElementById('stage');if(!box||!window.THREE)return;
  var T=THREE,cv=box.querySelector('canvas'),R;
  try{R=new T.WebGLRenderer({canvas:cv,antialias:true,alpha:true})}catch(e){box.style.display='none';return}
  R.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
  var S=new T.Scene(),C=new T.PerspectiveCamera(32,1,.1,50);C.position.set(0,0,7.2);
  S.add(new T.AmbientLight(0xffffff,.75));
  var d=new T.DirectionalLight(0xffffff,.9);d.position.set(3,4,5);S.add(d);
  var y=new T.PointLight(0xffd500,.9,14);y.position.set(-3,-1,3);S.add(y);
  var G=new T.Group();S.add(G);
  function rr(w,h,r){var s=new T.Shape(),x=-w/2,z=-h/2;s.moveTo(x+r,z);s.lineTo(x+w-r,z);s.quadraticCurveTo(x+w,z,x+w,z+r);s.lineTo(x+w,z+h-r);s.quadraticCurveTo(x+w,z+h,x+w-r,z+h);s.lineTo(x+r,z+h);s.quadraticCurveTo(x,z+h,x,z+h-r);s.lineTo(x,z+r);s.quadraticCurveTo(x,z,x+r,z);return s}
  var body=new T.Mesh(new T.ExtrudeGeometry(rr(1.06,2.12,.17),{depth:.1,bevelEnabled:true,bevelThickness:.03,bevelSize:.03,bevelSegments:4,curveSegments:14}),new T.MeshStandardMaterial({color:0x111111,roughness:.35,metalness:.55}));
  body.position.z=-.05;G.add(body);
  var scr=new T.Mesh(new T.ShapeGeometry(rr(.94,2.0,.12),14),new T.MeshBasicMaterial({color:0x1a2b22}));
  scr.position.z=.1;G.add(scr);
  var src=document.querySelector('.phone img');
  if(src){var im=new Image();im.onload=function(){var t=new T.Texture(im);t.encoding=T.sRGBEncoding;t.anisotropy=4;t.needsUpdate=true;
    var g=scr.geometry;g.computeBoundingBox();var b=g.boundingBox,w=b.max.x-b.min.x,h=b.max.y-b.min.y,p=g.attributes.position,uv=g.attributes.uv;
    for(var i=0;i<p.count;i++)uv.setXY(i,(p.getX(i)-b.min.x)/w,(p.getY(i)-b.min.y)/h);uv.needsUpdate=true;
    scr.material=new T.MeshBasicMaterial({map:t});};im.src=src.src}
  var cam=new T.Mesh(new T.CircleGeometry(.035,16),new T.MeshBasicMaterial({color:0x000000}));cam.position.set(0,.93,.101);G.add(cam);
  var ring=new T.Mesh(new T.TorusGeometry(1.5,.012,8,120),new T.MeshBasicMaterial({color:0xffd500}));ring.rotation.x=1.25;G.add(ring);
  function coinTex(){var c=document.createElement('canvas');c.width=c.height=128;var x=c.getContext('2d');x.fillStyle='#ffd500';x.fillRect(0,0,128,128);x.fillStyle='#111';x.font='800 78px Inter,Arial,sans-serif';x.textAlign='center';x.textBaseline='middle';x.fillText('\u20B5',64,70);return new T.CanvasTexture(c)}
  var ct=coinTex(),items=[];
  for(var k=0;k<5;k++){
    var coin=new T.Mesh(new T.CylinderGeometry(.22,.22,.05,40),[new T.MeshStandardMaterial({color:0xffd500,metalness:.6,roughness:.3}),new T.MeshStandardMaterial({map:ct}),new T.MeshStandardMaterial({map:ct})]);
    coin.userData={a:k/5*Math.PI*2,r:1.55+(k%2)*.35,s:.5+k*.07,h:(k-2)*.34};G.add(coin);items.push(coin)}
  for(var j=0;j<5;j++){
    var cube=new T.Mesh(new T.BoxGeometry(.2,.2,.2),new T.MeshStandardMaterial({color:j%2?0x111111:0xffffff,roughness:.4,metalness:.2}));
    cube.userData={a:j/5*Math.PI*2+.6,r:1.4+(j%3)*.28,s:-.35-j*.05,h:(j-2)*.42,c:1};G.add(cube);items.push(cube)}
  var rx=.12,ry=-.5,vx=0,vy=0,drag=false,lx=0,ly=0,t0=0,idle=0,run=true,still=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function size(){var w=box.clientWidth,h=box.clientHeight;R.setSize(w,h,false);C.aspect=w/h;C.updateProjectionMatrix();var f=Math.min(1,w/h/.8);G.scale.setScalar(.7+.3*f)}
  size();window.addEventListener('resize',size);
  box.addEventListener('pointerdown',function(e){drag=true;lx=e.clientX;ly=e.clientY;box.classList.add('drag','used');try{box.setPointerCapture(e.pointerId)}catch(x){}});
  box.addEventListener('pointermove',function(e){if(!drag)return;vy=(e.clientX-lx)*.012;vx=(e.clientY-ly)*.008;ry+=vy;rx=Math.max(-.7,Math.min(.7,rx+vx));lx=e.clientX;ly=e.clientY;idle=0});
  function up(){drag=false;box.classList.remove('drag')}
  box.addEventListener('pointerup',up);box.addEventListener('pointercancel',up);
  function frame(t){
    if(!run)return;var s=t/1000;
    if(!drag){ry+=vy;vy*=.95;rx+=(0.1-rx)*.03;idle+=1;if(Math.abs(vy)<.002)ry+=.0035;}
    G.rotation.y=ry;G.rotation.x=rx;
    items.forEach(function(m){var u=m.userData,a=u.a+s*u.s;m.position.set(Math.cos(a)*u.r,u.h+Math.sin(s*.9+u.a)*.12,Math.sin(a)*u.r);m.rotation.x=s*.7;m.rotation.y=s*.9});
    ring.rotation.z=s*.25;R.render(S,C);requestAnimationFrame(frame)}
  if(still){R.render(S,C)}else{requestAnimationFrame(frame)}
  if('IntersectionObserver' in window)new IntersectionObserver(function(es){var on=es[0].isIntersecting;if(on&&!run&&!still){run=true;requestAnimationFrame(frame)}else if(!on)run=false}).observe(box);
})();


(function(){
  var T=window.THREE,box=document.getElementById('fxstage');
  var still=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* 3D forex candles */
  if(T&&box){(function(){
    var cv=box.querySelector('canvas'),R;
    try{R=new T.WebGLRenderer({canvas:cv,antialias:true,alpha:true})}catch(e){box.style.display='none';return}
    R.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
    var S=new T.Scene(),C=new T.PerspectiveCamera(34,1,.1,60);C.position.set(0,1.6,9.5);C.lookAt(0,.2,0);
    S.add(new T.AmbientLight(0xffffff,.7));var dl=new T.DirectionalLight(0xffffff,.9);dl.position.set(4,6,5);S.add(dl);
    var G=new T.Group();S.add(G);
    var grid=new T.GridHelper(9,18,0x333a42,0x242a30);grid.position.y=-1.5;G.add(grid);
    var seed=7;function rnd(){seed=(seed*16807)%2147483647;return seed/2147483647}
    var price=0,candles=[],N=24;
    for(var i=0;i<N;i++){
      var o=price,ch=(rnd()-.42)*.95;price+=ch;var cl=price,hi=Math.max(o,cl)+rnd()*.28,lo=Math.min(o,cl)-rnd()*.28,up=cl>=o;
      var col=up?0x22c55e:0xef4444,m=new T.MeshStandardMaterial({color:col,roughness:.4,metalness:.1});
      var h=Math.max(.06,Math.abs(cl-o)),g=new T.Group();
      var body=new T.Mesh(new T.BoxGeometry(.22,1,.22),m);body.scale.y=h;body.position.y=(o+cl)/2;
      var wick=new T.Mesh(new T.BoxGeometry(.04,1,.04),m);wick.scale.y=hi-lo;wick.position.y=(hi+lo)/2;
      g.add(body);g.add(wick);g.position.x=(i-(N-1)/2)*.36;g.scale.y=.001;G.add(g);candles.push(g)}
    G.position.y=-.3;
    var line=[];for(var k=0;k<N;k++){}
    var rx=.28,ry=-.55,vy=0,drag=false,lx=0,ly=0,t0=null,run=true;
    function size(){var w=box.clientWidth,h=box.clientHeight;R.setSize(w,h,false);C.aspect=w/h;C.updateProjectionMatrix()}
    size();window.addEventListener('resize',size);
    box.addEventListener('pointerdown',function(e){drag=true;lx=e.clientX;ly=e.clientY;box.classList.add('drag','used');try{box.setPointerCapture(e.pointerId)}catch(x){}});
    box.addEventListener('pointermove',function(e){if(!drag)return;vy=(e.clientX-lx)*.01;ry+=vy;rx=Math.max(.05,Math.min(.8,rx+(e.clientY-ly)*.006));lx=e.clientX;ly=e.clientY});
    function endDrag(){drag=false;box.classList.remove('drag')}box.addEventListener('pointerup',endDrag);box.addEventListener('pointercancel',endDrag);
    function frame(t){if(!run)return;if(t0===null)t0=t;var s=(t-t0)/1000;
      if(!drag){ry+=vy;vy*=.95;if(Math.abs(vy)<.002)ry+=.004}
      G.rotation.y=ry;G.rotation.x=rx;
      candles.forEach(function(g,i){var p=Math.min(1,Math.max(0,(s*1.4-i*.05)));p=1-Math.pow(1-p,3);g.scale.y=Math.max(.001,p)});
      R.render(S,C);requestAnimationFrame(frame)}
    if(still){candles.forEach(function(g){g.scale.y=1});R.render(S,C)}else{requestAnimationFrame(frame)}
    if('IntersectionObserver' in window)new IntersectionObserver(function(es){var on=es[0].isIntersecting;if(on&&!run&&!still){run=true;requestAnimationFrame(frame)}else if(!on)run=false}).observe(box);
  })()}
  /* AIG phones tilt with scroll */
  var ph=document.querySelector('.phones');
  if(ph&&!still){var tick=false;function upd(){tick=false;var r=ph.getBoundingClientRect(),c=r.top+r.height/2,p=(c-innerHeight/2)/(innerHeight/2);p=Math.max(-1,Math.min(1,p));ph.style.setProperty('--sp',p.toFixed(3))}
    window.addEventListener('scroll',function(){if(!tick){tick=true;requestAnimationFrame(upd)}},{passive:true});upd()}
  /* books follow the finger */
  document.querySelectorAll('.book').forEach(function(b){var cv=b.querySelector('.cover');if(!cv||still)return;
    b.addEventListener('pointermove',function(e){var r=b.getBoundingClientRect(),x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;cv.style.transition='transform .08s linear';cv.style.transform='rotateY('+(-10+x*50)+'deg) rotateX('+(-y*26)+'deg) translateY(-6px)'});
    b.addEventListener('pointerleave',function(){cv.style.transition='';cv.style.transform=''});});
  /* gentle reveal for things below the fold */
  if('IntersectionObserver' in window&&!still){
    var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{rootMargin:'0px 0px -8% 0px'});
    document.querySelectorAll('section h2, .lead, .row, .strip figure, .book, .plan, .about > *, .biz > *').forEach(function(el){if(el.getBoundingClientRect().top>innerHeight){el.classList.add('rv');io.observe(el)}});
  }
})();


(function(){
  var hd=document.querySelector('header'),mb=hd&&hd.querySelector('.menu');
  if(mb){
    function set(o){hd.classList.toggle('open',o);mb.setAttribute('aria-expanded',o?'true':'false');mb.setAttribute('aria-label',o?'Close menu':'Open menu')}
    mb.addEventListener('click',function(){set(!hd.classList.contains('open'))});
    hd.querySelectorAll('nav a').forEach(function(a){a.addEventListener('click',function(){set(false)})});
    document.addEventListener('keydown',function(e){if(e.key==='Escape')set(false)});
    document.addEventListener('click',function(e){if(!hd.contains(e.target))set(false)});
    window.addEventListener('resize',function(){if(innerWidth>900)set(false)});
  }
  if('IntersectionObserver' in window){
    var links={};document.querySelectorAll('nav a[href^="#"]').forEach(function(a){links[a.getAttribute('href').slice(1)]=a});
    var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){Object.keys(links).forEach(function(k){links[k].classList.toggle('on',k===e.target.id)})}})},{rootMargin:'-45% 0px -50% 0px'});
    Object.keys(links).forEach(function(k){var el=document.getElementById(k);if(el)io.observe(el)});
  }
})();
