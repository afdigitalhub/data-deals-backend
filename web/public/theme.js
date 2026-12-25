try{var t=localStorage.getItem('aig-theme');document.documentElement.setAttribute('data-theme',t==='dark'?'dark':'light')}catch(e){document.documentElement.setAttribute('data-theme','light')}
// Agent store pages (and their join and group links) carry the agent's own brand: no opening screen there.
try{if(/^\/(store|join|g)(\/|$)/.test(location.pathname))document.documentElement.className+=' no-splash'}catch(e){}
// Festive season (1 December to 6 January): a Christmas hat sits on the logo.

