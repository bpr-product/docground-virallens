export const themeKey = 'docground-theme';
/** Runs before first paint, with a fixed script covered by the existing CSP hashes. */
export const themeBootScript = `try{var t=localStorage.getItem('${themeKey}');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}`;
