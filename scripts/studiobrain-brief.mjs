#!/usr/bin/env node
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { callHostedMcp } from '../src/hosted-mcp-client.js';

const contentPath = /^[A-Za-z][A-Za-z0-9_ -]*\/[a-z0-9][a-z0-9_]{0,79}\/[A-Za-z0-9_]+\.md$/;
const imagePath = /^[A-Za-z][A-Za-z0-9_ -]*\/[a-z0-9][a-z0-9_]{0,79}\/images\/[a-z0-9_]+\.webp$/;
const sizeLimit = 128 * 1024;
const pixelFileLimit = 2 * 1024 * 1024;

async function hosted(tool, args) {
  const call = await callHostedMcp(tool, args, { oauth: { interactive: false } });
  if (!call.ok) throw new Error(call.error || 'Hosted brief is unavailable.');
  const result = call.result?.structuredContent ?? JSON.parse(call.result?.content?.find(part => part.type === 'text')?.text || 'null');
  if (!result || typeof result !== 'object') throw new Error('Invalid hosted brief response.');
  return result;
}

async function writeEntity(root, relative, content) {
  const allowed = typeof content === 'string'
    ? contentPath.test(relative) && Buffer.byteLength(content) <= sizeLimit
    : imagePath.test(relative) && Buffer.isBuffer(content) && content.length <= pixelFileLimit;
  if (!allowed) {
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
  try { await writeFile(file, content, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(Buffer.from(content))) {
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
    const pictures = Object.entries(data.pictures || {});
    for (const [slot, relative] of pictures) {
      const image = await hosted('studio_brief_get', { ...scope, picture_slot: slot, picture_version: data.version });
      if (image.content_type !== 'image/webp' || typeof image.webp_base64 !== 'string' || image.webp_base64.length > 2_800_000) {
        throw new Error(`Invalid brief picture: ${slot}`);
      }
      await writeEntity(root, relative, Buffer.from(image.webp_base64, 'base64'));
    }
    process.stdout.write(`Exported ${entries.length} entities and ${pictures.length} pictures to ${root}${sep}\n`);
    return;
  }
  if (paths.length > 200) throw new Error('Pass up to 200 StudioBrain Markdown files.');
  const documents = [];
  const pictures = [];
  for (const file of paths) {
    const meta = await lstat(file);
    const name = basename(file);
    if (meta.isFile() && /\.md$/i.test(name) && meta.size <= sizeLimit) {
      documents.push({ studiobrain_document: await readFile(file, 'utf8') });
    } else if (meta.isFile() && /^[a-z0-9][a-z0-9_]{0,79}\.webp$/.test(name) && meta.size <= pixelFileLimit) {
      pictures.push({ slot: name.slice(0, -5), webp_base64: (await readFile(file)).toString('base64') });
    } else {
      throw new Error(`Invalid StudioBrain Markdown or brief WebP file: ${file}`);
    }
  }
  let current = await hosted('studio_brief_get', scope);
  for (let offset = 0; offset < documents.length; offset += 16) {
    current = await hosted('studio_brief_set', {
      ...scope, expected_version: current.version, entities: documents.slice(offset, offset + 16),
    });
  }
  for (const picture of pictures) {
    current = await hosted('studio_brief_set', { ...scope, expected_version: current.version, picture });
  }
  process.stdout.write(`Imported ${documents.length} entities and ${pictures.length} pictures. Brief version ${current.version}.\n`);
}

main(process.argv.slice(2)).catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
