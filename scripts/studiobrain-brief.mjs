#!/usr/bin/env node
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { callHostedMcp } from '../src/hosted-mcp-client.js';

const contentPath = /^[A-Za-z][A-Za-z0-9_ -]*\/[a-z0-9][a-z0-9_]{0,79}\/[A-Za-z0-9_]+\.md$/;
const sizeLimit = 128 * 1024;

async function hosted(tool, args) {
  const call = await callHostedMcp(tool, args, { oauth: { interactive: false } });
  if (!call.ok) throw new Error(call.error || 'Hosted brief is unavailable.');
  const result = call.result?.structuredContent ?? JSON.parse(call.result?.content?.find(part => part.type === 'text')?.text || 'null');
  if (!result || typeof result !== 'object') throw new Error('Invalid hosted brief response.');
  return result;
}

async function writeEntity(root, relative, text) {
  if (!contentPath.test(relative) || typeof text !== 'string' || Buffer.byteLength(text) > sizeLimit) {
    throw new Error('The hosted brief returned an invalid StudioBrain export file.');
  }
  const parts = relative.split('/');
  let folder = root;
  for (const part of parts.slice(0, -1)) {
    folder = resolve(folder, part);
    await mkdir(folder).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if (!(await lstat(folder)).isDirectory()) throw new Error(`Export directory is not a regular directory: ${folder}`);
  }
  const file = resolve(folder, parts.at(-1));
  try { await writeFile(file, text, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(file)).isFile() || (await readFile(file, 'utf8')) !== text) {
      throw new Error(`Export would replace existing content: ${file}`);
    }
  }
}

async function main([mode, orgId, projectId, ...paths]) {
  if (!['import', 'export'].includes(mode) || !orgId || !projectId || !paths.length) {
    throw new Error('Usage: node scripts/studiobrain-brief.mjs export <org> <project> <content-dir> | import <org> <project> <markdown> [...]');
  }
  const scope = { org_id: orgId, ...(projectId === '-' ? {} : { project_id: projectId }) };
  if (mode === 'export') {
    if (paths.length !== 1) throw new Error('Pass one content directory.');
    const root = resolve(paths[0]);
    if (!(await lstat(root)).isDirectory()) throw new Error('Choose an existing StudioBrain content directory.');
    const data = await hosted('studio_brief_get', { ...scope, view: 'export' });
    const entries = Object.entries(data.files || {});
    for (const [relative, text] of entries) await writeEntity(root, relative, text);
    process.stdout.write(`Exported ${entries.length} entities to ${root}${sep}\n`);
    return;
  }
  if (paths.length > 200) throw new Error('Pass up to 200 StudioBrain Markdown files.');
  const documents = [];
  for (const file of paths) {
    const meta = await lstat(file);
    if (!meta.isFile() || !/\.md$/i.test(file) || meta.size > sizeLimit) throw new Error(`Invalid StudioBrain Markdown file: ${file}`);
    documents.push({ studiobrain_document: await readFile(file, 'utf8') });
  }
  let current = await hosted('studio_brief_get', scope);
  for (let offset = 0; offset < documents.length; offset += 16) {
    current = await hosted('studio_brief_set', {
      ...scope, expected_version: current.version, entities: documents.slice(offset, offset + 16),
    });
  }
  process.stdout.write(`Imported ${documents.length} entities. Brief version ${current.version}.\n`);
}

main(process.argv.slice(2)).catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
