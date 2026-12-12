import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createService} from '../server.mjs';

async function fixture(settings, sessions) {
  await mkdir('.cache', {recursive:true});
  const repo=await mkdtemp(path.resolve('.cache/project-groups-'));
  await mkdir(path.join(repo,'workspace'));
  await mkdir(path.join(repo,'.mrmak'));
  await writeFile(path.join(repo,'workspace/workspace.json'),'{"entities":[]}');
  await writeFile(path.join(repo,'.mrmak/settings.json'),JSON.stringify(settings));
  await writeFile(path.join(repo,'.mrmak/sessions.json'),JSON.stringify(sessions));
  return repo;
}
const tab=(id,cwd,tabOrder,extra={})=>({id,cwd,tabOrder,name:id,agent:'shell',open:true,pinned:false,status:'stopped',createdAt:'2026-10-20T12:00:00Z',...extra});
const service=repo=>createService({repo,mcpOptions:{home:repo,env:{}}});

test('custom project names survive ungrouping with no History members and restarting', async () => {
  const game = path.resolve('.cache/Game'), tools = path.resolve('.cache/Tools');
  const repo = await fixture({ groupColors: { Campaign: '#123456' }, collapsedGroups: ['Campaign'] }, [
    tab('Game one', game, 0, { group: 'Campaign', pinned: true }),
    tab('Game two', game, 1, { group: 'Campaign' }),
    tab('Tools one', tools, 2, { group: 'Workshop' }),
  ]);
  let app = await service(repo);
  try {
    const ids = app.sessions.active().map(x => x.id);
    await app.sessions.toggleProjectGroups();
    assert.ok(app.sessions.active().every(x => x.group === null));
    await app.close(); app = await service(repo);
    await app.sessions.toggleProjectGroups();
    assert.deepEqual(app.sessions.active().map(x => x.id), ids);
    assert.deepEqual(app.sessions.active().map(x => x.group), ['Campaign', 'Campaign', 'Workshop']);
    assert.equal(app.sessions.get('Game one').pinned, true);
    const saved = JSON.parse(await readFile(path.join(repo, '.mrmak/settings.json'), 'utf8'));
    assert.equal(saved.groupColors.Campaign, '#123456');
    assert.deepEqual(saved.collapsedGroups, ['Campaign']);
    await app.sessions.renameGroup('Campaign', 'New campaign');
    await app.sessions.toggleProjectGroups();
    await app.sessions.toggleProjectGroups();
    assert.equal(app.sessions.get('Game one').group, 'New campaign');
    await app.sessions.toggleProjectGroups();
    await app.sessions.deleteGroup('New campaign');
    await app.sessions.toggleProjectGroups();
    assert.equal(app.sessions.get('Game one').group, 'Game', 'deleting a remembered group does not restore its name');
  } finally { await app.close(); }
});

test('legacy project groups retain saved project order, chat IDs, preferences and native group edits after restart',async()=>{
  const tools=path.resolve('.cache/Tools'),game=path.resolve('.cache/Game');
  const repo=await fixture({groupTabsByProject:true,projectOrder:[tools,game],workspaceTheme:'antigravity',chatTheme:'plum',usageDirection:'remaining',selectedId:'Game one'},[
    tab('Game one',game,0),tab('Tools one',tools,1),tab('Game two',game,2),tab('Tools two',tools,3),
  ]);
  let app=await service(repo);
  try {
    assert.deepEqual(app.sessions.active().map(x=>x.id),['Tools one','Tools two','Game one','Game two']);
    assert.deepEqual(app.sessions.active().map(x=>x.group),['Tools','Tools','Game','Game']);
    const saved=JSON.parse(await readFile(path.join(repo,'.mrmak/settings.json'),'utf8'));
    assert.equal(saved.groupTabsByProject,false);
    assert.equal(saved.workspaceTheme,'antigravity');assert.equal(saved.chatTheme,'plum');
    assert.equal(saved.usageDirection,'remaining');assert.equal(saved.selectedId,'Game one');
    await app.sessions.renameGroup('Tools','Work');
    await app.sessions.moveGroup('Work',false,'Game one','after');
    await app.close();app=await service(repo);
    assert.deepEqual(app.sessions.active().map(x=>x.id),['Game one','Game two','Tools one','Tools two']);
    assert.deepEqual(app.sessions.active().map(x=>x.group),['Game','Game','Work','Work']);
  } finally {await app.close();}
});

test('project grouping separates same-named folders, preserves closed chats and pinning, and requires authentication',async()=>{
  const a=path.resolve('.cache/A/Game'),b=path.resolve('.cache/B/Game');
  const repo=await fixture({},[tab('One',a,0),tab('Two',b,1),tab('Three',a,2),tab('Pinned',b,3,{pinned:true}),tab('History',path.resolve('.cache/C/Game'),4,{open:false,group:'Archive'})]);
  const app=await service(repo);
  try {
    const request=headers=>fetch(app.origin+'/api/groups/by-project',{method:'POST',headers});
    assert.equal((await request({})).status,401);
    const headers={Authorization:`Bearer ${app.token}`};
    assert.equal((await request(headers)).status,200);
    const ids=app.sessions.active().map(x=>x.id);
    assert.deepEqual(ids,['Pinned','One','Three','Two']);
    const first=app.sessions.get('One').group,second=app.sessions.get('Two').group;
    assert.ok(first&&second);assert.notEqual(first,second);
    assert.equal(app.sessions.get('Three').group,first);
    assert.equal(app.sessions.get('Pinned').group,second);
    assert.equal(app.sessions.get('History').group,'Archive');
    assert.equal(app.sessions.get('History').tabOrder,4);
    assert.equal(app.sessions.projectGrouped(),true);
    await request(headers);
    assert.deepEqual(app.sessions.active().map(x=>x.id),['Pinned','One','Two','Three'],'the second click puts the tabs back in place');
    assert.deepEqual(app.sessions.active().map(x=>x.group),[null,null,null,null]);
    assert.equal(app.sessions.get('History').group,'Archive');
    await request(headers);
    assert.deepEqual(app.sessions.active().map(x=>x.id),ids);
    assert.equal(app.sessions.get('One').group,first);assert.equal(app.sessions.get('Two').group,second);
  } finally {await app.close();}
});

test('grouping by project and back restores the owner\'s mixed groups and tab order, also after a restart', async () => {
  const game = path.resolve('.cache/Game'), tools = path.resolve('.cache/Tools'), site = path.resolve('.cache/Site');
  const repo = await fixture({}, [
    tab('Game paused', game, 0, { group: 'Paused' }), tab('Tools paused', tools, 1, { group: 'Paused' }),
    tab('Site', site, 2, { group: 'Apps' }), tab('Tools app', tools, 3, { group: 'Apps' }),
    tab('Game main', game, 4), tab('Old', path.resolve('.cache/Old'), 5, { open: false, group: 'Archive' }),
  ]);
  let app = await service(repo);
  const layout = () => app.sessions.active().map(x => [x.id, x.group]);
  try {
    const before = layout();
    await app.sessions.toggleProjectGroups();
    assert.equal(app.sessions.projectGrouped(), true);
    assert.deepEqual(app.sessions.active().map(x => x.group), ['Game', 'Game', 'Tools', 'Tools', 'Site']);
    await app.close(); app = await service(repo);
    await app.sessions.toggleProjectGroups();
    assert.deepEqual(layout(), before);
    assert.equal(app.sessions.get('Old').group, 'Archive');
    // A tab opened while grouped by project follows the restored ones, ungrouped.
    await app.sessions.toggleProjectGroups();
    const extra = app.sessions.make({ ...tab('New', site, 9), group: 'Site' });
    app.sessions.items.set(extra.id, extra);
    await app.sessions.toggleProjectGroups();
    assert.deepEqual(layout().at(-1), ['New', null]);
    assert.deepEqual(layout().slice(0, -1), before);
  } finally { await app.close(); }
});
