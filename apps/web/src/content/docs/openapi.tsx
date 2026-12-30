import { Fragment, type ReactNode } from 'react';
import spec from '../../../public/openapi.json';
import { Block, Endpoint, Field, Fields, Tab, Table, Tabs } from '@/components/docs/kit';
import { GITHUB } from '@/content/site-map';
import { examples, type Call } from './api-examples';

/**
 * Turns operations and schemas of openapi.json into the parts that documentation pages are made of. Plain functions, so that search,
 * contents and Markdown see what they return.
 */
export type Schema = {
  $ref?: string; type?: string | string[]; description?: string; properties?: Record<string, Schema>; required?: string[]; items?: Schema; additionalProperties?: boolean | Schema;
  enum?: unknown[]; const?: unknown; oneOf?: Schema[]; anyOf?: Schema[]; allOf?: Schema[]; default?: unknown; format?: string; contentEncoding?: string;
  minimum?: number; maximum?: number; minLength?: number; maxLength?: number; minItems?: number; maxItems?: number;
};
type Parameter = { $ref?: string; name: string; in: 'path' | 'query' | 'header'; required?: boolean; description?: string; schema: Schema };
type Media = { schema: Schema };
type Answer = { $ref?: string; description: string; headers?: Record<string, { $ref?: string; description?: string; schema: Schema }>; content?: Record<string, Media> };
export type Operation = {
  operationId: string; summary: string; description?: string; tags: string[]; security?: Record<string, unknown>[]; parameters?: Parameter[];
  requestBody?: { $ref?: string; description?: string; required?: boolean; content: Record<string, Media> }; responses: Record<string, Answer>; 'x-rate-limit'?: { requests: number; windowSeconds: number };
};
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'options';
type PathItem = Partial<Record<Method, Operation>> & { parameters?: Parameter[] };
/** The file has whole paths, for x402 directories. The pages leave out the base path, which all of them share. */
const BASE = '/api/v1';
const file = spec as unknown as { servers: { url: string }[]; paths: Record<string, PathItem>; components: Record<string, Record<string, unknown>> };
const doc = { ...file, paths: Object.fromEntries(Object.entries(file.paths).map(([path, item]) => [path.slice(BASE.length), item])) };
export const API = file.servers[0]!.url + BASE;

/** Every operation but the CORS preflights, in the order of the file. */
export const operations = Object.entries(doc.paths).flatMap(([path, item]) =>
  Object.entries(item).filter(([method]) => method !== 'parameters' && method !== 'options').map(([method, op]) => ({ method: method.toUpperCase(), path, op: op as Operation })));
/** `createPaymentLink` becomes `create-payment-link`. Links to an endpoint depend on it, so an operationId shouldn't change. */
export const idOf = (op: Operation) => op.operationId.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const pageOf: Record<string, string> = { Facilitator: 'api/facilitator', 'PQ402 Pay': 'api/pay', Sessions: 'api/sessions', 'Paid APIs': 'api/paid', Demo: 'api/paid', 'Mainnet reads': 'api/reads', Readiness: 'api/reads' };
export const hrefOf = (method: string, path: string) => {
  const op = doc.paths[path]?.[method.toLowerCase() as Method];
  if (!op) throw new Error(`${method} ${path} is not in openapi.json`);
  return `/docs/${pageOf[op.tags[0]!]}#${idOf(op)}`;
};

/** Objects that many endpoints share. Each is described once, and fields link there. */
const shared: Record<string, [label: string, href: string]> = {
  PaymentRequired: ['Payment terms', '/docs/api#payment-required'], CheckoutPaymentRequired: ['Payment terms', '/docs/api#payment-required'],
  PaymentRequirements: ['Offer', '/docs/api#offer'], PaymentPayload: ['Payment', '/docs/api#payment'], BridgeAuthorization: ['Bridge authorization', '/docs/api#bridge-authorization'],
  Receipt: ['Receipt', '/docs/api#receipt'], EncryptedResponse: ['Encrypted answer', '/docs/api#encrypted-answer'],
  PublicCheckout: ['Checkout', '/docs/api/pay#checkout-object'], CheckoutOrder: ['Order', '/docs/api/pay#order-object'],
  Session: ['Session', '/docs/api/sessions#session-object'], SessionOpen: ['Open request', '/docs/api/sessions#open-request'], SessionVoucher: ['Voucher', '/docs/api/sessions#voucher'],
  SessionClose: ['Close request', '/docs/api/sessions#close-request'], SessionStatement: ['Closing statement', '/docs/api/sessions#closing-statement'], SessionTerms: ['Session terms', '/docs/api/sessions#session-terms'],
  DelegationCertificate: ['Delegation certificate', '/docs/api/paid#delegation-certificate'],
};
/** Long lists of codes, which the errors page explains. */
const codeLists: Record<string, [label: string, href: string]> = {
  VerifyReason: ['verify errors', '/docs/errors#verify'], SettleReason: ['settle errors', '/docs/errors#settle'],
  PayInputProblem: ['PQ402 Pay errors', '/docs/errors#pay'], PayPaymentProblem: ['PQ402 Pay errors', '/docs/errors#pay'], WebhookDeliveryProblem: ['webhook delivery problems', '/docs/errors#pay-webhooks'],
};

/* Text */

/** Descriptions that need other words here: they name schemas that readers don't see. */
const reworded: Record<string, string> = {
  'A whole number of lamports. A string, because it can exceed what a JSON number holds exactly.': 'A whole number of lamports, as a string.',
  'The same as in `Exposure`.': 'The same as from `/check`.',
};
const typographic = (text: string) => text.replace(/(\w)'(?=\w)/g, '$1’').replace(/s'(?=\s)/g, 's’').replace(/"([^"]*)"/g, '“$1”');
const pathIn = (code: string, self?: string) => {
  const path = code.replace(/^(?:GET|POST) /, '').replace(/<id>/g, '{id}');
  if (path === self) return;
  const item = doc.paths[path] ?? doc.paths[path.replace('/receipts/{id}', '/receipts/{receiptId}')];
  if (!item) return;
  const real = doc.paths[path] ? path : path.replace('/receipts/{id}', '/receipts/{receiptId}');
  return hrefOf(code.startsWith('GET ') || !item.post ? 'GET' : 'POST', real);
};
/** Inline Markdown: code, links and bold. The path of an endpoint links to it. */
function inline(text: string, self?: string): ReactNode[] {
  return text.split(/(`[^`]+`|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|PROTOCOL\.md)/).map((part, i) => {
    if (i % 2 === 0) return typographic(part);
    if (part === 'PROTOCOL.md') return <a key={i} href={`${GITHUB}/blob/main/docs/PROTOCOL.md`}>PROTOCOL.md</a>;
    if (part.startsWith('`')) { const code = part.slice(1, -1), href = pathIn(code, self); return href ? <a key={i} href={href}><code>{code}</code></a> : <code key={i}>{code}</code>; }
    if (part.startsWith('**')) return <strong key={i}>{typographic(part.slice(2, -2))}</strong>;
    const [, label, href] = part.match(/^\[(.+)\]\((.+)\)$/)!;
    return <a key={i} href={href!.replace('https://pq402.com/', '/')}>{label}</a>;
  });
}
/** Paragraphs and lists. A block whose lines all start with a name and a colon is a list too. */
function blocks(text: string, self?: string): ReactNode[] {
  return text.trim().split(/\n\s*\n/).map((block, i) => {
    const lines = block.split('\n'), list = lines.every((l) => /^- /.test(l)) || (lines.length > 1 && lines.every((l) => /^`[^`]+`: /.test(l)));
    return list ? <ul key={i}>{lines.map((l) => <li key={l}>{inline(l.replace(/^- /, ''), self)}</li>)}</ul> : <p key={i}>{inline(lines.join(' '), self)}</p>;
  });
}
const codes = (values: unknown[]) => values.flatMap((v, i) => [i ? ', ' : '', <code key={i}>{String(v)}</code>]);
const count = (n: number) => n.toLocaleString('en-US');

/* Schemas */

type Opened = Schema & { name?: string; nullable?: boolean };
const target = (ref: string) => ref.split('/').slice(1).reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], doc);
/** Follows references, merges `allOf` and reads "this or null". What stands next to a reference wins. */
function open(schema: Schema): Opened {
  let out: Opened = schema;
  while (out.$ref) { const { $ref, ...own } = out; out = { ...(target($ref) as Schema), name: own.name ?? $ref.split('/').at(-1)!, ...own }; }
  if (out.allOf) {
    const { allOf, ...own } = out;
    for (const part of [...allOf].reverse()) { const from = open(part); own.properties = { ...from.properties, ...own.properties }; own.required = [...(from.required ?? []), ...(own.required ?? [])]; own.type ??= from.type; }
    out = own;
  }
  if (out.oneOf?.some((s) => s.type === 'null')) {
    const { oneOf, ...own } = out, rest = oneOf.filter((s) => s.type !== 'null');
    out = rest.length === 1 ? { ...open(rest[0]!), ...own, nullable: true } : { ...own, oneOf: rest, nullable: true };
  }
  if (Array.isArray(out.type) && out.type.includes('null')) { const rest = out.type.filter((t) => t !== 'null'); out = { ...out, type: rest.length === 1 ? rest[0] : rest, nullable: true }; }
  if (out.enum?.includes(null)) out = { ...out, enum: out.enum.filter((v) => v !== null), nullable: true };
  return out;
}
const isObject = (s: Opened) => Boolean(s.properties) || s.type === 'object';
function typeOf(schema: Schema, many = false): string {
  const s = open(schema), object = s.name && shared[s.name];
  const plain = (): string => {
    if (object) return `${object[0]} object${many ? 's' : ''}`;
    if (s.const !== undefined) return s.const === '' ? 'empty string' : JSON.stringify(s.const);
    if (s.type === 'array') return `array${many ? 's' : ''} of ${typeOf(s.items!, true)}`;
    const variants = s.oneOf ?? s.anyOf;
    const word = variants && !s.type ? [...new Set(variants.map((v) => { const o = open(v); return o.const === undefined ? typeOf(v) : typeof o.const; }))].join(' or ')
      : s.enum ? [...new Set(s.enum.map((v) => (typeof v === 'number' ? 'integer' : typeof v)))].join(' or ')
      : s.format === 'date-time' ? 'ISO 8601 time' : s.format === 'uri' ? 'URL' : s.contentEncoding === 'base64' ? 'base64 string' : Array.isArray(s.type) ? s.type.join(' or ') : s.type ?? 'object';
    return many ? word.split(' or ').map((w) => `${w}s`).join(' or ') : word;
  };
  return plain() + (s.nullable ? ' or null' : '');
}
/** What a schema allows, in sentences. */
function limits(s: Opened): ReactNode[] {
  const out: ReactNode[] = [], add = (node: ReactNode) => out.push(' ', <Fragment key={out.length}>{node}</Fragment>);
  if (s.enum && s.enum.length > 1 && !(s.name && codeLists[s.name])) add(<>One of {codes(s.enum)}.</>);
  else if (s.enum?.length === 1) add(<>Always {codes(s.enum)}.</>);
  if (s.type === 'array') { const item = open(s.items!); if (item.enum) add(<>Each is one of {codes(item.enum)}.</>); }
  const min = s.minimum, max = s.maximum;
  if (min !== undefined && max !== undefined) add(`From ${count(min)} to ${count(max)}.`);
  else if (max !== undefined) add(`At most ${count(max)}.`);
  else if (min) add(`At least ${count(min)}.`);
  if (s.maxLength) add(`At most ${count(s.maxLength)} characters.`);
  if (s.maxItems) add(s.minItems ? `From ${s.minItems} to ${s.maxItems} items.` : `At most ${s.maxItems} items.`);
  if (s.default !== undefined && !isObject(s)) add(<>Default: <code>{String(s.default)}</code>.</>);
  const list = s.name ? codeLists[s.name] : undefined, named = (s.oneOf ?? s.anyOf ?? []).map((v) => open(v).name).filter((n): n is string => Boolean(n && codeLists[n]));
  const lists = list ? [list] : named.map((n) => codeLists[n]!);
  if (lists.length) add(<>See the {lists.map(([label, href], i) => <Fragment key={label}>{i ? ' and the ' : ''}<a href={href}>{label}</a></Fragment>)}.</>);
  const object = s.name ? shared[s.name] : s.type === 'array' ? shared[open(s.items!).name ?? ''] : undefined;
  if (object) add(<>See <a href={object[1]}>{object[0]}</a>.</>);
  return out;
}

export type Options = {
  /** Names the forms of a part that has several, by its path: `body`, `answer` or `answer.extra`. */
  variants?: Record<string, string[]>;
  /** Replaces what the schema says about a field, by its path. */
  fields?: Record<string, ReactNode>;
};
const DEPTH = 2;
function field(name: string, schema: Schema, at: string, depth: number, required: boolean, request: boolean, options: Options): ReactNode {
  const s = open(schema), written = options.fields?.[at];
  const type = typeOf(schema) + (request || required ? '' : ', optional');
  const about = written ?? describe(s, at, depth, request, options);
  return <Field key={name} name={name} type={type} required={request && required}>{about}</Field>;
}
function describe(s: Opened, at: string, depth: number, request: boolean, options: Options): ReactNode {
  const text = s.description && (reworded[s.description.trim()] ?? s.description), parts = text ? blocks(text) : [], more = limits(s);
  const inside = s.type === 'array' ? open(s.items!) : typeof s.additionalProperties === 'object' ? open(s.additionalProperties) : s;
  const nested = (s.name && shared[s.name]) || (inside.name && shared[inside.name]) ? null : inner(inside, at, depth, request, options);
  const each = nested && inside !== s && s.type !== 'array' ? ' Each value has these fields.' : '';
  // One paragraph stays inline, so that the limits follow it on the same line.
  if (parts.length === 1 && text) return <>{inline(text.trim().replace(/\s*\n\s*/g, ' '))}{more}{each}{nested}</>;
  return <>{parts}{more.length > 0 && (parts.length ? <p>{more.slice(1)}</p> : more.slice(1))}{each}{nested}</>;
}
function inner(s: Opened, at: string, depth: number, request: boolean, options: Options): ReactNode {
  const forms = (s.oneOf ?? s.anyOf)?.map(open).filter((v) => v.properties);
  if (!s.properties && !forms?.length) return null;
  if (depth >= DEPTH) return <> Has {codes(Object.keys(s.properties ?? Object.assign({}, ...forms!.map((f) => f.properties))))}.</>;
  if (s.properties) return Object.keys(s.properties).length > 0 && <Fields>{list(s, at, depth + 1, request, options)}</Fields>;
  return forms!.map((form, i) => <Fields key={i} title={variant(options, at, i)}>{list(form, at, depth + 1, request, options)}</Fields>);
}
const list = (s: Opened, at: string, depth: number, request: boolean, options: Options) => Object.entries(s.properties ?? {}).map(([name, value]) => field(name, value, `${at}.${name}`, depth, s.required?.includes(name) ?? false, request, options));
function variant(options: Options, at: string, i: number): string {
  const name = options.variants?.[at]?.[i];
  if (!name) throw new Error(`Name form ${i + 1} of ${at} with "variants"`);
  return name;
}
/** The fields of a named schema, for the sections that describe shared objects. */
export function objectFields(name: string, options: Options & { of?: string; request?: boolean } = {}) {
  let s = open({ $ref: `#/components/schemas/${name}` });
  if (options.of) s = open(s.properties![options.of]!);
  return <Fields>{list(s, name, 0, options.request ?? false, options)}</Fields>;
}

/* Examples */

/** Keys, signatures and transactions run to thousands of characters. The page shows how they start. */
const LONG = 100;
const shorten = (value: unknown): unknown => typeof value === 'string' ? (/^(?:v1=)?[A-Za-z0-9+/]+=*$/.test(value) && value.length > LONG ? `${value.slice(0, 24)}…` : value)
  : Array.isArray(value) ? value.map(shorten) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shorten(v)])) : value;
/** JSON with short objects and lists on one line. */
function json(value: unknown, indent = ''): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const isList = Array.isArray(value), entries = isList ? value.map((v) => json(v, `${indent}  `)) : Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${json(v, `${indent}  `)}`);
  if (!entries.length) return isList ? '[]' : '{}';
  const line = isList ? `[${entries.join(', ')}]` : `{ ${entries.join(', ')} }`;
  if (!line.includes('\n') && line.length + indent.length <= 52) return line;
  return `${isList ? '[' : '{'}\n${entries.map((e) => `${indent}  ${e}`).join(',\n')}\n${indent}${isList ? ']' : '}'}`;
}
const reason: Record<number, string> = { 200: 'OK', 201: 'Created', 400: 'Bad request', 402: 'Payment required', 403: 'Forbidden', 404: 'Not found', 405: 'Method not allowed', 409: 'Conflict', 410: 'Gone' };
function answerBlock(status: number, value: unknown) {
  const title = `${status} ${reason[status]}`;
  if (typeof value === 'string') return <Block key={title} title={title} lang="html" wrap code={value} />;
  const short = shorten(value), cutShort = JSON.stringify(short) !== JSON.stringify(value);
  return <Block key={title} title={cutShort ? `${title}, shortened` : title} lang="json" code={json(short)} />;
}
export const urlOf = (path: string, { params = {}, query }: Call) => `${API}${path.replace(/\{(\w+)\}/g, (_, name: string) => params[name] ?? name)}${query ? `?${query}` : ''}`;
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;
/** The command, and the body in a file of its own when it holds keys or signatures. */
function callBlocks(method: string, path: string, call: Call): ReactNode[] {
  const { headers = {}, body } = call, url = urlOf(path, call), short = shorten(body), inFile = JSON.stringify(short) !== JSON.stringify(body);
  const lines = [`curl ${call.status === 402 || call.status === 405 ? '-i ' : ''}${method !== 'GET' && body === undefined ? `-X ${method} ` : ''}${call.query ? quote(url) : url}`];
  if (body !== undefined) lines.push(`-H 'Content-Type: application/json'`);
  for (const [name, value] of Object.entries(headers)) lines.push(value.includes('$') ? `-H "${name}: ${value}"` : `-H '${name}: ${value}'`);
  if (body !== undefined) lines.push(inFile ? '-d @body.json' : `-d ${quote(json(body))}`);
  return [<Block key="curl" title="curl" lang="bash" code={lines.join(' \\\n  ')} />, inFile && <Block key="body" title="body.json, shortened" lang="json" code={json(short)} />];
}
function aside(method: string, path: string) {
  const example = examples[`${method} ${path}`];
  if (!example) throw new Error(`Add an example for ${method} ${path} to api-examples.ts`);
  const { calls, refused } = example, [first] = calls;
  if (calls.length > 1) return <Tabs label="Example requests">{calls.map((call) => <Tab key={call.name} name={call.name!}>{callBlocks(method, path, call)}{answerBlock(call.status, call.answer)}</Tab>)}</Tabs>;
  return <>
    {callBlocks(method, path, first!)}
    {refused ? <Tabs label="Example answers"><Tab name={`${first!.status}`}>{answerBlock(first!.status, first!.answer)}</Tab><Tab name={`${refused[0]}`}>{answerBlock(...refused)}</Tab></Tabs> : answerBlock(first!.status, first!.answer)}
  </>;
}

/* Operations */

const jsonOf = (content?: Record<string, Media>) => content?.['application/json']?.schema;
type Errors = { codes: unknown[]; links: string[]; objects: string[] };
/** The error codes that an answer can have. The errors page explains the longer lists. */
function errorsOf(schema: Schema): Errors {
  const s = open(schema), none: Errors = { codes: [], links: [], objects: [] };
  if (s.oneOf) return s.oneOf.map(errorsOf).reduce((all, e) => ({ codes: [...all.codes, ...e.codes], links: [...all.links, ...e.links], objects: [...all.objects, ...e.objects] }), none);
  if (s.name && shared[s.name]) return { ...none, objects: [s.name] };
  const code = s.properties?.error ?? s.properties?.errorReason ?? s.properties?.invalidReason;
  if (!code) return none;
  const read = (part: Schema): Errors => {
    const o = open(part), parts = o.oneOf ?? o.anyOf;
    if (o.name && codeLists[o.name]) return { ...none, links: [o.name] };
    if (parts) return parts.map(read).reduce((all, e) => ({ ...none, codes: [...all.codes, ...e.codes], links: [...all.links, ...e.links] }), none);
    return { ...none, codes: (o.enum ?? (o.const === undefined ? [] : [o.const])).filter((v) => /^[a-z_]+$/i.test(String(v))) };
  };
  return read(code);
}
function errorNote(schema?: Schema): ReactNode {
  if (!schema) return null;
  const found = errorsOf(schema), values = [...new Set(found.codes)], object = found.objects[0] && shared[found.objects[0]];
  const links = [...new Map(found.links.map((name) => codeLists[name]!)).entries()];
  return <>
    {object && <> The body has the <a href={object[1]}>{object[0].toLowerCase()}</a>.</>}
    {values.length > 0 && <> {values.length > 1 ? 'Codes' : 'Code'}: {codes(values)}.</>}
    {links.length > 0 && <> See the {links.map(([label, href], i) => <Fragment key={label}>{i ? ' and the ' : ''}<a href={href}>{label}</a></Fragment>)}.</>}
  </>;
}
const kinds = [['path', 'Path parameters'], ['query', 'Query parameters'], ['header', 'Headers']] as const;

export type OperationOptions = Options & { title?: string; /** Added to the rate limit. */ limit?: ReactNode; /** Shown after the description. */ notes?: ReactNode };
/** One operation of openapi.json as an Endpoint, with its example from api-examples.ts. */
export function operation(method: string, path: string, options: OperationOptions = {}) {
  const item = doc.paths[path], op = item?.[method.toLowerCase() as Method];
  if (!op) throw new Error(`${method} ${path} is not in openapi.json`);
  const resolved = <T extends { $ref?: string }>(node: T): T => (node.$ref ? (target(node.$ref) as T) : node);
  const parameters = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(resolved);
  const body = op.requestBody && resolved(op.requestBody), bodySchema = jsonOf(body?.content);
  const answers = Object.entries(op.responses).map(([status, answer]) => [status, resolved(answer)] as const);
  const [status, main] = answers.find(([code, a]) => code.startsWith('2') && a.content) ?? answers.find(([code]) => code === '402' || code === '405')!;
  const answerSchema = jsonOf(main.content), answerObject = answerSchema && shared[open(answerSchema).name ?? ''];
  const headers = Object.entries(main.headers ?? {}).filter(([name]) => name !== 'Cache-Control').map(([name, h]) => [name, h.$ref ? (target(h.$ref) as typeof h) : h] as const);
  const token = op.security?.some((s) => 'apiKey' in s), limit = op['x-rate-limit'];

  const part = (title: string, schema: Schema, at: string, request: boolean) => {
    const s = open(schema), forms = s.properties ? undefined : s.oneOf?.map(open);
    if (!forms) return Object.keys(s.properties ?? {}).length ? <Fields title={title}>{list(s, at, 0, request, options)}</Fields> : null;
    return forms.map((form, i) => {
      const object = form.name && shared[form.name];
      return object ? <p key={i}>You can also send a <a href={object[1]}>{object[0]} object</a> alone, as the whole body.</p> : <Fields key={i} title={`${title}: ${variant(options, at, i)}`}>{list(form, at, 0, request, options)}</Fields>;
    });
  };
  return (
    <Endpoint id={idOf(op)} title={options.title ?? typographic(op.summary)} method={method} path={path} aside={aside(method, path)}>
      {op.description && blocks(op.description.replace('in the order listed in `PolicyCheck`', 'in the order of `checks` in the answer'), path)}
      {options.notes}
      <ul>
        <li><strong>Authentication:</strong> {token ? <><a href="/docs/api#authentication">merchant token</a>{op.security!.some((s) => !Object.keys(s).length) ? ', optional' : ', required'}</> : 'none'}</li>
        <li><strong>Rate limit:</strong> {limit ? `${limit.requests} requests ${limit.windowSeconds === 60 ? 'a minute' : `in ${limit.windowSeconds} seconds`}` : 'none set'}{options.limit && <>, {options.limit}</>}</li>
        {body?.description && <li><strong>Body:</strong> {body.description.replace(/^At/, 'at').replace(/\.$/, '').replace('. A body is optional', ', and optional')}</li>}
      </ul>
      {kinds.map(([where, title]) => { const of = parameters.filter((p) => p.in === where); return of.length > 0 && <Fields key={where} title={title}>{of.map((p) => field(p.name, { ...p.schema, ...(p.description && { description: p.description }) }, `${where}.${p.name}`, 0, p.required ?? false, true, options))}</Fields>; })}
      {bodySchema && part('Request body', bodySchema, 'body', true)}
      {answerObject ? null : answerSchema && part(`Answer (${status})`, answerSchema, 'answer', false)}
      {headers.length > 0 && <Fields title="Answer headers">{headers.map(([name, h]) => <Field key={name} name={name} type={typeOf(h.schema)}>{h.description ? inline(h.description) : open(h.schema).description && inline(open(h.schema).description!)}</Field>)}</Fields>}
      <Table label={`Status codes of ${method} ${path}`} head={['Status', 'Meaning']} rows={answers.map(([code, a]) => [<code key={code}>{code}</code>, <>{inline(a.description.trim().replace(/\n/g, ' '), path)}{a.content?.['image/svg+xml'] && ' Answers with an SVG image.'}{code.startsWith('2') ? null : errorNote(jsonOf(a.content))}</>])} />
    </Endpoint>
  );
}

/** Every endpoint with its limit, for the introduction. */
export const endpointTable = (about: Record<string, string>) => (
  <Table label="Endpoints" head={['Endpoint', 'What it does', 'Requests a minute']} rows={operations.map(({ method, path, op }) => [
    <a key={path} href={hrefOf(method, path)}><code>{`${method} ${path}`}</code></a>, inline(about[`${method} ${path}`] ?? op.summary), op['x-rate-limit'] ? String(op['x-rate-limit'].requests) : 'No set limit',
  ])} />
);
