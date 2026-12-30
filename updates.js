// Metadata only. There is no code loader, install endpoint or GitHub login.
(() => {
  'use strict';
  function repository(input) {
    const value=String(input||'').trim().replace(/^https:\/\/github\.com\//i,'')
      .replace(/\/(?:releases(?:\/latest)?)?\/?$/i,'').replace(/\.git$/i,'');
    if(!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[a-z0-9_.-]{1,100}$/i.test(value) ||
       value.split('/')[0].includes('--') || /^\.+$/.test(value.split('/')[1])) throw Error('Enter a GitHub repository as owner/project or paste its HTTPS link.');
    return value;
  }
  function parts(version) {
    const v=String(version);
    if (!/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2,3}$/.test(v)) throw Error('Invalid release version.');
    const a=v.split('.').map(Number);
    if(a.some(n=>n>65535))throw Error('Invalid release version.');
    return a;
  }
  function newer(version,installed) {
    const a=parts(version),b=parts(installed);
    for(let i=0;i<4;i++){
      const diff=(a[i]||0)-(b[i]||0);
      if(diff)return diff>0;
    }
    return false;
  }
  function links(input,version) {
    const repo=repository(input);
    parts(version);
    const base='https://github.com/'+repo+'/releases';
    return {releases:base+'/latest',zip:base+'/download/v'+version+'/NokiTrader.exe'};
  }
  async function check(input,request=fetch) {
    const repo=repository(input);
    let response;
    try {
      response=await request('https://api.github.com/repos/'+repo+'/releases/latest',{
        credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
        headers:{Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(10000)
      });
    } catch { throw Error('Could not reach GitHub. Check your connection or use the releases link.'); }
    if (response.status===404) throw Error('No public release was found. Check the repository or open Releases if it is private.');
    if ([403,429].includes(response.status)) throw Error('GitHub blocked this check. Try again later or open Releases.');
    if (!response.ok) throw Error('GitHub could not check releases (HTTP '+response.status+').');
    const data=await response.json();
    if (data?.draft || data?.prerelease || typeof data?.tag_name!=='string' || !data.tag_name.startsWith('v')) {
      throw Error('Expected a published release tagged vX.Y.Z.');
    }
    const version=data.tag_name.slice(1);
    const urls=links(repo,version);
    const name='NokiTrader.exe';
    const asset=Array.isArray(data.assets) && data.assets.find(a=>a?.name===name && a.state==='uploaded');
    if (!asset || typeof asset.browser_download_url!=='string' ||
        asset.browser_download_url.toLowerCase()!==urls.zip.toLowerCase()) throw Error('This release has no matching Noki Trader executable. Open Releases to review it.');
    return {repository:repo,version};
  }
  globalThis.TradeUpdates=Object.freeze({repository,links,newer,check});
})();
