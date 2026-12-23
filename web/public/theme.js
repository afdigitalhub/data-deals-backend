try{var t=localStorage.getItem('aig-theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}
// Agent store pages (and their join and group links) carry the agent's own brand: no AIG opening screen there.
try{if(/^\/(store|join|g)(\/|$)/.test(location.pathname))document.documentElement.className+=' no-splash'}catch(e){}
// Festive season (1 December to 6 January): a Christmas hat sits on the logo.
try{var d=new Date(),m=d.getMonth(),dd=d.getDate();if(m===11||(m===0&&dd<=6))document.documentElement.className+=' xmas'}catch(e){}
