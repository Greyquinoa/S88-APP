'use strict';

// Upload / XML hardening tests: XXE, entity expansion ("billion laughs"), external DTDs,
// deep nesting, oversize and non-XML uploads, unauthenticated uploads, upload rate limit.
// Part 1 is pure (no DB). Part 2 spawns the real server on an isolated cloned DB.
// Run: node src/tests/security.test.js   (or: npm run test:security)

const fs = require('fs');
const os = require('os');
const path = require('path');
const xml2js = require('xml2js');
const { makeHarness } = require('./helpers/harness');
const { assertSafeXml } = require('../auth/xmlSafety');
const { parseLibraryXML } = require('../xmlParser');
const { parsePcs7Config } = require('../pcs7ConfigParser');
const { parseSimaticMLBuffer } = require('../importer/simaticml/parser');

const H = makeHarness({ db: 's88_sectest', port: 3996 });
const { check } = H;

// A file whose contents must never show up in any parse result or response.
const SECRET = 'TOP-SECRET-MARKER-' + Date.now();
const secretFile = path.join(os.tmpdir(), 's88-xxe-secret.txt');
fs.writeFileSync(secretFile, SECRET);
const secretUrl = 'file:///' + secretFile.replace(/\\/g, '/');

const HOSTILE = {
  'XXE (external file entity)': `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "${secretUrl}">]><Document>&x;</Document>`,
  'XXE (lowercase entity keyword)': `<!DOCTYPE d [<!entity x SYSTEM "${secretUrl}">]><Document>&x;</Document>`,
  'external DTD reference': '<?xml version="1.0"?><!DOCTYPE Document SYSTEM "http://127.0.0.1:1/evil.dtd"><Document/>',
  'billion laughs': '<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">]><Document>&d;</Document>',
  'parameter entity': '<!DOCTYPE d [<!ENTITY % p SYSTEM "http://127.0.0.1:1/p.dtd"> %p;]><Document/>',
  'deeply nested (stack exhaustion)': '<Document>' + '<a>'.repeat(3000) + '</a>'.repeat(3000) + '</Document>',
};
const BENIGN = '<?xml version="1.0" encoding="utf-8"?><Document><Project Name="P"><ObjectList/></Project></Document>';

const rejects = async (fn) => { try { const r = await fn(); return { threw: false, leaked: JSON.stringify(r).includes(SECRET) }; } catch (e) { return { threw: true, name: e.name, leaked: String(e.message).includes(SECRET) }; } };

async function unitTests() {
  console.log('\nxml2js itself (documents why the guard is defence in depth)\n');
  const raw = await xml2js.parseStringPromise(HOSTILE['XXE (external file entity)']).catch(e => ({ err: e.message }));
  check('xml2js/sax does not resolve external file entities', !JSON.stringify(raw).includes(SECRET));

  console.log('\nassertSafeXml guard\n');
  for (const [name, xml] of Object.entries(HOSTILE)) {
    check(`rejects: ${name}`, (await rejects(async () => assertSafeXml(xml))).name === 'UnsafeXmlError');
  }
  check('accepts a normal SimaticML document', assertSafeXml(BENIGN) === BENIGN);
  check('accepts comments and CDATA in a normal document', assertSafeXml('<Document><!-- c --><a><![CDATA[x < y]]></a></Document>').includes('CDATA'));

  console.log('\nEvery importer parser refuses hostile XML\n');
  const parsers = {
    parseLibraryXML: (b) => parseLibraryXML(b),
    parsePcs7Config: (b) => parsePcs7Config(b),
    parseSimaticMLBuffer: (b) => parseSimaticMLBuffer(b),
  };
  for (const [pname, fn] of Object.entries(parsers)) {
    for (const [name, xml] of Object.entries(HOSTILE)) {
      const r = await rejects(() => fn(Buffer.from(xml)));
      check(`${pname} rejects ${name}`, r.threw && r.name === 'UnsafeXmlError' && !r.leaked, JSON.stringify(r));
    }
  }
  const ok = await parseSimaticMLBuffer(Buffer.from(BENIGN));
  check('benign document still parses', ok.rootKey === 'Document');
}

function form(field, buffer, filename = 'x.xml') {
  const fd = new FormData();
  fd.append(field, new Blob([buffer]), filename);
  return fd;
}

async function httpTests() {
  await H.setupDb();
  const A = { email: 'admin@sec.local', password: 'correct horse battery staple' };
  const ca = H.createAdmin(A.email, A.password);
  if (ca.status !== 0) throw new Error('create-admin failed: ' + ca.stderr);
  const server = await H.startServer({ UPLOAD_RATE_LIMIT: '14' });
  try {
    const anon = new H.Client();
    const me = new H.Client();
    await me.login(A.email, A.password);
    const pid = (await me.req('POST', '/api/projects', { name: 'Upload Test' })).data.id;

    const targets = [
      ['sfc-import upload',    `/api/sfc-import/project/${pid}/upload`,          'sfcfile'],
      ['pcs7-config parse',    `/api/projects/${pid}/pcs7-config/parse-xml`,     'pcs7xml'],
      ['library upload',       `/api/projects/${pid}/library/upload`,            'library'],
    ];

    console.log('\nUploads over HTTP\n');
    check('unauthenticated upload → 401', (await anon.req('POST', targets[0][1], form('sfcfile', Buffer.from(BENIGN)))).status === 401);
    check('upload without CSRF token → 403', (await me.req('POST', targets[0][1], form('sfcfile', Buffer.from(BENIGN)), { 'x-csrf-token': '' })).status === 403);

    for (const [label, url, field] of targets) {
      for (const name of ['XXE (external file entity)', 'billion laughs']) {
        const r = await me.req('POST', url, form(field, Buffer.from(HOSTILE[name])));
        check(`${label}: ${name} → 4xx, nothing leaked`, r.status >= 400 && r.status < 500 && !JSON.stringify(r.data).includes(SECRET), `(got ${r.status} ${JSON.stringify(r.data).slice(0, 120)})`);
      }
    }
    const junk = await me.req('POST', `/api/io/project/${pid}/upload`, form('iolist', Buffer.from('this is not an excel file'), 'x.xlsx'));
    check('non-spreadsheet upload rejected without crashing', junk.status >= 400 && !JSON.stringify(junk.data).includes(' at '), `(got ${junk.status})`);

    const big = await me.req('POST', targets[0][1], form('sfcfile', Buffer.alloc(51 * 1024 * 1024, 97)));
    check('oversize upload (51 MB > 50 MB limit) → 413', big.status === 413, `(got ${big.status})`);
    check('server still healthy after hostile uploads', (await anon.req('GET', '/api/healthz')).status === 200);

    // Limit is 14 multipart requests / 15 min / user; ~11 already sent above.
    let limited = 0;
    for (let i = 0; i < 8; i++) {
      const r = await me.req('POST', targets[0][1], form('sfcfile', Buffer.from(BENIGN)));
      if (r.status === 429) limited++;
    }
    check('upload rate limit kicks in (429)', limited > 0);
    check('non-upload requests unaffected by upload limit', (await me.req('GET', '/api/projects')).status === 200);
  } finally {
    server.kill();
    await new Promise(r => setTimeout(r, 500));
    await H.dropDb().catch(() => {});
  }
}

(async () => {
  try {
    await unitTests();
    await httpTests();
  } catch (e) { console.error(e); await H.dropDb().catch(() => {}); fs.rmSync(secretFile, { force: true }); process.exit(1); }
  fs.rmSync(secretFile, { force: true });
  process.exit(H.summary());
})();
