try{var t=localStorage.getItem('aig-theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}
// The text size the person picked on this phone.
try{var z=Number(localStorage.getItem('aig-text-size'));if(z===90||z===100||z===110||z===120)document.documentElement.style.setProperty('--ts',String(z/100))}catch(e){}
// Agent store pages (and their join and group links) carry the agent's own brand: no AIG opening screen there.
try{if(/^\/(store|join|g)(\/|$)/.test(location.pathname))document.documentElement.className+=' no-splash'}catch(e){}
// Festive season (1 December to 6 January): a Christmas hat sits on the logo.
try{var d=new Date(),m=d.getMonth(),dd=d.getDate();if(m===11&&dd>=1&&dd<=26)document.documentElement.className+=' noel'}catch(e){}
// If the site has not started after 12 seconds (an old saved page after an update, or a file that failed), clear the saved copy and load it fresh, once.
try{setTimeout(function(){var r=document.getElementById('root');if(!r||r.childNodes.length||navigator.onLine===false)return;var k='dd-fresh-at',n=Date.now();if(n-Number(sessionStorage.getItem(k)||0)<120000)return;sessionStorage.setItem(k,String(n));var go=function(){location.reload()};if(window.caches)caches.keys().then(function(a){return Promise.all(a.map(function(x){return caches.delete(x)}))}).then(go,go);else go()},12000)}catch(e){}
