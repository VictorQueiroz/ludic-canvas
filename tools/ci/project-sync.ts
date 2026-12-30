import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const project = 'PVT_kwHOAFbe-M4Bxl8J';
const repo = 'VictorQueiroz/ludic-canvas';
const fields = ['Status', 'Unlocks'];
const quote = JSON.stringify;
function api(query: string) {
  const response = JSON.parse(
    execFileSync('gh', ['api', 'graphql', '--input', '-'], {
      input: quote({ query }),
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 8388608,
    }),
  );
  if (response.errors || !response.data) throw new Error('Incomplete GitHub response');
  return response.data;
}

type PR = { state: string; isDraft: boolean };
type Snapshot = {
  closed: boolean;
  blocked: boolean;
  tracker: boolean;
  activeChild: boolean;
  current: string | undefined;
  prs: readonly PR[];
};
function status(s: Snapshot) {
  if (s.closed) return 'Done';
  if (s.blocked) return 'Blocked';
  const open = s.prs.filter((p) => p.state === 'OPEN');
  if (open.some((p) => !p.isDraft)) return 'In Review';
  if (open.length || s.activeChild || s.prs.some((p) => p.state === 'MERGED')) return 'In Progress';
  if (s.current === 'In Progress' || s.current === 'Backlog') return s.current;
  return s.tracker ? 'Backlog' : 'Ready';
}
type Connection<T> = { totalCount: number; nodes: T[] };
type State = { state: string };
type Issue = State & {
  id: string;
  number: number;
  repository: { nameWithOwner: string };
  blockedBy: Connection<State>;
  blocking: Connection<State>;
  subIssues: Connection<State & { id: string }>;
  closedByPullRequestsReferences: Connection<PR>;
};
type Row = { id: string; content: Issue; status?: { name: string }; count?: { number: number } };
type Field = { name: string; id: string; options?: { name: string; id: string }[] };
function complete<T>(connection: Connection<T>) {
  assert.equal(connection.totalCount, connection.nodes.length, 'Truncated connection; stopping');
  assert(connection.nodes.every(Boolean), 'Inaccessible relationship; stopping');
  return connection.nodes;
}
function unlockCount(issue: Pick<Issue, 'state' | 'blocking'>) {
  if (issue.state === 'CLOSED') return 0;
  return complete(issue.blocking).filter((x) => x.state === 'OPEN').length;
}
function sync(apply: boolean, request = api) {
  const rows = new Map<string, Row>();
  let after = '';
  let definitions: Field[];
  let legacy: PR;
  do {
    const data = request(`{
      repository(owner:"VictorQueiroz",name:"ludic-canvas"){pullRequest(number:208){state isDraft}}
      node(id:"${project}"){...on ProjectV2{
        viewerCanUpdate fields(first:80){nodes{...on ProjectV2FieldCommon{name id} ...on ProjectV2SingleSelectField{options{name id}}}}
        items(first:60 ${after}){
          pageInfo{endCursor hasNextPage}
          nodes{id isArchived
            status:fieldValueByName(name:"Status"){...on ProjectV2ItemFieldSingleSelectValue{name}}
            count:fieldValueByName(name:"Unlocks"){...on ProjectV2ItemFieldNumberValue{number}}
            content{...on Issue{id number state repository{nameWithOwner}
              blockedBy(first:50){totalCount nodes{state}}
              blocking(first:50){totalCount nodes{state}}
              subIssues(first:100){totalCount nodes{id state}}
              closedByPullRequestsReferences(first:50,includeClosedPrs:true){totalCount nodes{state isDraft}}
            }}
          }
        }
      }}
    }`);
    assert(data.node.viewerCanUpdate, 'Project write access required');
    legacy = data.repository.pullRequest;
    assert(legacy);
    definitions = data.node.fields.nodes;
    const { nodes, pageInfo } = data.node.items;
    for (const item of nodes) {
      if (!item.isArchived && item.content?.repository?.nameWithOwner === repo) rows.set(item.content.id, item);
    }
    after = pageInfo.hasNextPage ? 'after:' + quote(pageInfo.endCursor) : '';
  } while (after);
  const [st, count] = fields.map((name) => definitions.find((f) => f.name === name));
  assert(st?.id === 'PVTSSF_lAHOAFbe-M4Bxl8JzhvdWpk' && count?.id === 'PVTF_lAHOAFbe-M4Bxl8Jzhvhjp8');
  assert(rows.size > 0, 'No visible issues');
  const computed = new Map<string, string>();
  function resolve(id: string): string {
    if (computed.has(id)) return computed.get(id)!;
    const item = rows.get(id)!;
    const issue = item.content;
    const kids = complete(issue.subIssues);
    const prs = [...complete(issue.closedByPullRequestsReferences)];
    // This PR predates its follow-up ticket and is not a GitHub closing reference.
    if (issue.number === 213) prs.push(legacy);
    const result = status({
      closed: issue.state === 'CLOSED',
      blocked: complete(issue.blockedBy).some((x) => x.state === 'OPEN'),
      tracker: kids.length > 0,
      activeChild: kids.some(
        (x) => x.state === 'CLOSED' || (rows.has(x.id) && ['In Progress', 'In Review'].includes(resolve(x.id))),
      ),
      current: item.status?.name,
      prs,
    });
    computed.set(id, result);
    return result;
  }
  const changes: string[] = [];
  for (const [id, item] of rows) {
    const next = resolve(id);
    const unlocks = unlockCount(item.content);
    function add(field: string, value: string) {
      changes.push(
        `updateProjectV2ItemFieldValue(input:{projectId:${quote(project)},itemId:${quote(item.id)},fieldId:${quote(field)},value:{${value}}}){projectV2Item{id}}`,
      );
    }
    if (next !== item.status?.name) {
      console.log('#%s Status %s -> %s', item.content.number, item.status?.name, next);
      add(st.id, 'singleSelectOptionId:' + quote(st.options!.find((o) => o.name === next)!.id));
    }
    if (unlocks !== item.count?.number) {
      console.log('#%s Unlocks -> %s', item.content.number, unlocks);
      add(count.id, 'number:' + unlocks);
    }
  }
  if (apply && changes.length) {
    // Bound writes per pass. Any remainder is recomputed on the next tick.
    request(
      'mutation{' +
        changes
          .slice(0, 20)
          .map((m, i) => 'a' + i + ':' + m)
          .join(' ') +
        '}',
    );
  }
  console.log('%d issues; %d differences; %s', rows.size, changes.length, apply ? 'sync' : 'dry run');
}
if (process.argv.includes('--test')) {
  const base = { closed: false, blocked: false, tracker: false, activeChild: false, current: 'Blocked', prs: [] };
  const pr = { state: 'OPEN', isDraft: false };
  for (const [change, expected] of [
    [{}, 'Ready'],
    [{ blocked: true, prs: [pr] }, 'Blocked'],
    [{ closed: true, blocked: true }, 'Done'],
    [{ prs: [pr] }, 'In Review'],
    [{ prs: [{ ...pr, isDraft: true }] }, 'In Progress'],
    [{ prs: [{ ...pr, state: 'MERGED' }] }, 'In Progress'],
    [{ tracker: true }, 'Backlog'],
    [{ current: 'In Review', prs: [{ ...pr, state: 'CLOSED' }] }, 'Ready'],
    [{ current: 'Done' }, 'Ready'],
    [{ activeChild: true, tracker: true }, 'In Progress'],
  ] as const)
    assert.equal(status({ ...base, ...change }), expected);
  const blocking = { totalCount: 2, nodes: [{ state: 'OPEN' }, { state: 'CLOSED' }] };
  assert.equal(unlockCount({ state: 'OPEN', blocking }), 1);
  assert.equal(unlockCount({ state: 'CLOSED', blocking }), 0);
  assert.equal(unlockCount({ state: 'OPEN', blocking: { totalCount: 0, nodes: [] } }), 0);
  assert.throws(() => complete({ totalCount: 2, nodes: [] }));
  // Exercise both field mutations without giving PR tests any GitHub credentials.
  const empty = { totalCount: 0, nodes: [] };
  const fixture = {
    repository: { pullRequest: pr },
    node: {
      viewerCanUpdate: true,
      fields: {
        nodes: [
          { id: 'PVTSSF_lAHOAFbe-M4Bxl8JzhvdWpk', name: 'Status', options: [{ name: 'In Review', id: 'review' }] },
          { id: 'PVTF_lAHOAFbe-M4Bxl8Jzhvhjp8', name: 'Unlocks' },
        ],
      },
      items: {
        pageInfo: { hasNextPage: false },
        nodes: [
          {
            id: 'item',
            content: {
              id: 'issue',
              number: 213,
              repository: { nameWithOwner: repo },
              state: 'OPEN',
              blocking,
              blockedBy: empty,
              subIssues: empty,
              closedByPullRequestsReferences: empty,
            },
          },
        ],
      },
    },
  };
  const writes: string[] = [];
  const fake = (q: string) => {
    if (q.startsWith('mutation')) writes.push(q);
    return fixture;
  };
  sync(false, fake);
  assert.equal(writes.length, 0);
  sync(true, fake);
  assert.equal(writes.length, 1);
  assert.match(writes[0]!, /singleSelectOptionId:"review"/);
  assert.match(writes[0]!, /number:1/);
  console.log('Project sync tests passed');
} else sync(process.argv.includes('--apply'));
