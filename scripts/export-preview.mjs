import { readFileSync, writeFileSync, mkdirSync, renameSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, createApp } from '../src/server.mjs';
import { Store } from '../src/store.mjs';

// Build a lazy static bundle from public inputs and an isolated, empty database.
// A company snapshot is fetched only when its detail is opened; no collected DB,
// credentials, or raw API responses are copied into this output.
const modelInline = (filename) => {
  const source = readFileSync(path.join(ROOT,'public',filename),'utf8');
  const names = [...source.matchAll(/^export function\s+(\w+)\s*\(/gm)].map(match=>match[1]);
  const code = source.replace(/^import[^\n]+\n/gm,'').replace(/^export function /gm,'function ');
  return `const {${names.join(',')}}=(()=>{${code};return {${names.join(',')}};})();`;
};
const atomicWrite = (file, content) => {
  writeFileSync(`${file}.tmp`,content);
  renameSync(`${file}.tmp`,file);
};

export function exportPreview({siteBuild=false,directory,requestData}={}) {
  const output = path.resolve(directory || path.join(ROOT,siteBuild?'dist':'deliverables'));
  const snapshotsDirectory = path.join(output,'data','snapshots');
  mkdirSync(snapshotsDirectory,{recursive:true});
  let store;
  let request = requestData;
  if (!request) {
    store = new Store(':memory:');
    const server = createApp({store});
    request = url => {
      let response, status;
      server.emit('request',{url,method:'GET',headers:{host:'localhost'}},{
        writeHead(value){status=value;},
        end(body){response=JSON.parse(body);}
      });
      if (status!==200) throw new Error(`Static export failed: ${url} returned ${status}`);
      return response;
    };
  }
  try {
  const data = {__schemaVersion:1,__files:{}};
  const emitted = new Set();
  let snapshotBytes = 0;
  for (const mode of ['demo', 'live']) {
    const companies = request(`/api/companies?mode=${mode}`);
    data[`/api/companies?mode=${mode}`] = companies;
    data[`/api/status?mode=${mode}`] = {...request(`/api/status?mode=${mode}`),kisConfigured:false,dartConfigured:false,mappingConfigured:false,liveConnectionVerified:false};
    data[`/api/screener?mode=${mode}`] = request(`/api/screener?mode=${mode}`);
    for (const company of companies) {
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(company.ticker)) throw new Error('Unsafe company code in static export');
      const apiPath = `/api/snapshot/${company.ticker}?mode=${mode}`;
      if (data.__files[apiPath]) throw new Error('Duplicate company code in static export');
      const relative = `./data/snapshots/${mode}-${company.ticker}.json`;
      const content = JSON.stringify(request(apiPath));
      atomicWrite(path.join(output,relative),content);
      snapshotBytes += Buffer.byteLength(content);
      emitted.add(path.basename(relative));
      data.__files[apiPath] = relative;
    }
  }
  const models = [
    modelInline('chart-model.mjs'),
    modelInline('research-model.mjs'),
    modelInline('company-model.mjs'),
    modelInline('screener-model.mjs'),
    modelInline('update-model.mjs'),
    modelInline('per-band-model.mjs')
  ].join('\n');
  const app = models + '\n' + readFileSync(path.join(ROOT,'public/app.mjs'),'utf8').replace(/^import[^\n]+\n/gm,'');
  const css = readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
  const release = siteBuild ? '<script id="site-release" type="application/json">{"dataMode":"static","title":"Equity Snapshot"}</script>' : '';
  const script = `${release}<script id="preview-data" type="application/json">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script><script>(()=>{${app}\n})();</script>`;
  const html = readFileSync(path.join(ROOT,'public/index.html'),'utf8').replace('<link rel="stylesheet" href="/styles.css">',()=>`<style>${css}</style>`).replace('<script type="module" src="/app.mjs"></script>',()=>script).replaceAll('href="/"','href="?view=screener"');
  const file = path.join(output,siteBuild?'index.html':'equity-snapshot-preview.html');
  atomicWrite(file,html);
  // Remove obsolete generated snapshot files only, never unrelated output files.
  for (const filename of readdirSync(snapshotsDirectory)) {
    if (/^(demo|live)-[A-Za-z0-9_-]{1,32}\.json$/.test(filename) && !emitted.has(filename)) unlinkSync(path.join(snapshotsDirectory,filename));
  }
  return {file,snapshotFiles:emitted.size,htmlBytes:Buffer.byteLength(html),snapshotBytes};
  } finally {store?.close();}
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const result=exportPreview({siteBuild:process.argv.includes('--site')});
  console.log(JSON.stringify(result));
  console.log('Serve this directory over HTTP; company detail JSON files are loaded on demand.');
}
