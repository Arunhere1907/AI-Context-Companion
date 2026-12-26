import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateRenderShortcuts } from './validate-render-shortcuts.mjs';

const scripts = { 'render:demo': 'remotion render src/index.ts Demo out/demo.mp4' };
const root = 'export const RemotionRoot = () => <Composition id="Demo" />;';
const table = `### Render Shortcuts

| Command | Composition | Output |
|---|---|---|`;
const row = '| `npm run render:demo` | `Demo` | `out/demo.mp4` |';
const readme = `${table}\n${row}`;

function validate(changes) {
  return validateRenderShortcuts({ scripts, root, readme, ...changes });
}

test('the CLI validates the real video package from another directory', () => {
  const script = fileURLToPath(new URL('./validate-render-shortcuts.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [script], {
    cwd: new URL('../../', import.meta.url),
    encoding: 'utf8',
  });
  assert.match(output, /^Validated [1-9]\d* render shortcuts?\.$/m);
});

test('a matching shortcut passes without requiring a shortcut for every composition', () => {
  const result = validate({
    root: `export const RemotionRoot = () => (<><Composition id="Extra" /><Composition id="Demo" /></>);`,
  });
  assert.deepEqual(result, { count: 1, errors: [] });
});

test('discovers new scripts, tolerates reordered rows and whitespace, and ignores other sections and fences', () => {
  const result = validate({
    scripts: {
      ...scripts,
      'render:new-cut': ' remotion   render\t./src/index.ts NewCut  out/new.mp4 ',
      'preview:demo': 'remotion render src/index.ts Demo out/preview.mp4 --scale=0.5',
    },
    root: `export const RemotionRoot = () => {
      return (
        <>
          <Composition id="Demo" />
          <Composition
            component={Cut}
            id={'NewCut'}
          ></Composition>
        </>
      );
    };`,
    readme: [
      '## Approved Compositions',
      row,
      '~~~md',
      table,
      row,
      '~~~',
      table.replace('|---|---|---|', '| :--- | ---: | :---: |'),
      '| npm  run render:new-cut | NewCut | out/new.mp4 |',
      '| npm run preview:demo | Demo | out/preview.mp4 |',
      row,
      '',
      '`npm run render:demo` is a full render.',
      '```md',
      row,
      '```',
      '### Custom Renders',
      row,
    ]
      .join('\n')
      .replaceAll('\n', '\r\n'),
  });
  assert.deepEqual(result, { count: 2, errors: [] });
});

test('comments, unrelated IDs and unused JSX cannot register a shortcut target', () => {
  const { errors } = validate({
    root: `const unused = <Composition id="Demo" />;
      export const RemotionRoot = () => (
        <>
          {/* <Composition id="Demo" /> */}
          <div id="Demo">{label}</div>
          <Composition id="Other" />
        </>
      );`,
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[render:demo\].*Demo.*not registered.*src\/Root\.tsx/);
});

test('reports a documented shortcut missing from package.json', () => {
  const { errors } = validate({ readme: `${readme}\n${row.replace('render:demo', 'render:gone')}` });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[render:gone\].*README\.md.*missing from package\.json/);
});

test('reports both an unregistered script target and the resulting README mismatch', () => {
  const { errors } = validate({ scripts: { 'render:demo': scripts['render:demo'].replace('Demo', 'Unknown') } });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /\[render:demo\].*Unknown.*not registered/);
  assert.match(errors[1], /\[render:demo\].*ID mismatch.*package\.json.*Unknown.*README\.md.*Demo/);
});

test('either a stale README ID or output path fails independently', () => {
  const id = validate({ readme: readme.replace('Demo', 'Wrong') });
  assert.match(id.errors.join('\n'), /\[render:demo\].*ID mismatch.*package\.json.*Demo.*README\.md.*Wrong/);
  const path = validate({ readme: readme.replace('demo.mp4', 'wrong.mp4') });
  assert.match(
    path.errors.join('\n'),
    /\[render:demo\].*path mismatch.*package\.json.*demo\.mp4.*README\.md.*wrong\.mp4/,
  );
});

test('requires exactly one README row for each render script', () => {
  const missing = validate({ scripts: { ...scripts, 'render:extra': scripts['render:demo'] } });
  assert.match(missing.errors.join('\n'), /\[render:extra\].*Missing.*README\.md/);
  const duplicate = validate({ readme: `${readme}\n${row}` });
  assert.match(duplicate.errors.join('\n'), /\[render:demo\].*Duplicate.*README\.md/);
});

test('rejects unsupported commands instead of skipping them', () => {
  for (const command of [
    'remotion render src/index.ts Demo',
    'remotion render other.ts Demo out/demo.mp4',
    scripts['render:demo'] + ' && echo extra',
  ]) {
    const { errors } = validate({ scripts: { 'render:demo': command } });
    assert.match(errors.join('\n'), /\[render:demo\].*package\.json.*expected/);
  }
});

test('rejects missing, ambiguous and malformed tables, including extra broken rows', () => {
  for (const input of [
    '',
    table,
    readme + '\n' + table,
    readme.replace('---', 'bad'),
    readme.replace('\n|---', '\n\n|---'),
    table + '\n\n' + row,
    table + '\n<!--\n' + row + '\n-->',
    readme + '\n| npm run render:broken | Demo |',
  ]) {
    assert.match(validate({ readme: input }).errors.join('\n'), /README\.md: .*Render Shortcuts/);
  }
});

test('empty inputs, invalid TSX and dynamic IDs cannot silently pass', () => {
  assert.match(validate({ scripts: {}, root: '', readme: '' }).errors.join('\n'), /package\.json: no render/);
  assert.match(validate({ root: root + ' <' }).errors.join('\n'), /src\/Root\.tsx:/);
  assert.match(validate({ root: root.replace('"Demo"', '{id}') }).errors.join('\n'), /static string id/);
  const conditional = 'export const RemotionRoot = () => { if (flag) return null; return <Composition id="Demo" />; };';
  assert.match(validate({ root: conditional }).errors.join('\n'), /src\/Root\.tsx:/);
});
