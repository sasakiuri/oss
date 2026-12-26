// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

import yaml from 'js-yaml';

const directory = new URL('../contracts/v3/', import.meta.url);
const schema = JSON.parse(readFileSync(new URL('wire.schema.json', directory), 'utf8'));
const registry = JSON.parse(readFileSync(new URL('operation-registry.json', directory), 'utf8'));

function typeOf(shape) {
  if (shape.$ref) {
    const name = shape.$ref.replace(/^#\/\$defs\//, '');
    if (!Object.hasOwn(schema.$defs, name)) throw new Error('Unknown wire definition: ' + shape.$ref);
    return name;
  }
  if (Object.hasOwn(shape, 'const')) return JSON.stringify(shape.const);
  if (shape.enum) return shape.enum.map((value) => JSON.stringify(value)).join(' | ');
  const variants = shape.oneOf ?? shape.anyOf;
  if (variants) return variants.map((variant) => '(' + typeOf(variant) + ')').join(' | ');
  switch (shape.type) {
    case 'object': {
      if (!shape.properties) return 'Record<string, unknown>';
      const fields = Object.entries(shape.properties).map(
        ([key, value]) => JSON.stringify(key) + (shape.required?.includes(key) ? '' : '?') + ': ' + typeOf(value),
      );
      return '{ ' + fields.join('; ') + ' }';
    }
    case 'array':
      return 'Array<' + typeOf(shape.items) + '>';
    case 'integer':
      return 'number';
    case 'string':
    case 'boolean':
    case 'null':
      return shape.type;
    default:
      throw new Error('Unsupported wire schema type: ' + shape.type);
  }
}

const file = new URL('wire.ts', directory);
const content =
  '// Generated. Shapes only; runtime semantics, identity and rules validation are mandatory.\n' +
  Object.entries(schema.$defs)
    .map(([key, value]) => 'export type ' + key + ' = ' + typeOf(value) + ';')
    .join('\n') +
  '\n// Every wire definition by name, for validators that take the definition name.\nexport interface WireRecords {\n' +
  Object.keys(schema.$defs)
    .map((key) => '  ' + key + ': ' + key + ';')
    .join('\n') +
  '\n}\n';
const commands = schema.$defs.Command.oneOf.map((branch) => typeOf(branch));
for (const [name, spec] of Object.entries(registry)) {
  const command = schema.$defs[name + 'Command'];
  if (
    !commands.includes(name + 'Command') ||
    !['IMPLEMENTED', 'NOT_IMPLEMENTED'].includes(spec.status) ||
    (spec.note !== undefined && typeof spec.note !== 'string') ||
    command.properties.operation.const !== name ||
    command.required.includes('expectedControlRevision') !== spec.controlRevisionRequired
  )
    throw new Error('Registry mismatch: ' + name);
}
if (commands.length !== Object.keys(registry).length) throw new Error('Registry command count mismatch');
const api = yaml.load(readFileSync(new URL('openapi.yaml', directory), 'utf8'));
const resources = JSON.parse(readFileSync(new URL('resource-registry.json', directory), 'utf8'));
const responseType = (path) => api.paths[path].get.responses['200'].content['application/json'].schema;
for (const [kind, type] of Object.entries(resources)) {
  if (
    !Object.hasOwn(schema.$defs, type) ||
    responseType('/resources/' + kind + '/{id}').$ref !== './wire.schema.json#/$defs/' + type
  ) {
    throw new Error('OpenAPI resource mismatch: ' + kind);
  }
}
const declaredOperations = responseType('/capabilities').properties.supportedCommands.items.enum;
if (!isDeepStrictEqual([...declaredOperations].sort(), Object.keys(registry).sort()))
  throw new Error('OpenAPI operation catalog mismatch');
const listKinds = api.paths['/resources/{kind}'].get.parameters.find((param) => param.name === 'kind').schema.enum;
if (!isDeepStrictEqual([...listKinds].sort(), Object.keys(resources).sort()))
  throw new Error('OpenAPI list kinds mismatch');
function checkReferences(node) {
  if (!node || typeof node !== 'object') return;
  if ('$ref' in node) {
    const [file, name] = node.$ref.split('#/$defs/');
    if (file !== './wire.schema.json' || !Object.hasOwn(schema.$defs, name))
      throw new Error('Unknown OpenAPI reference: ' + node.$ref);
  }
  for (const item of Object.values(node)) checkReferences(item);
}
checkReferences(api.paths);
if (process.argv.includes('--write')) writeFileSync(file, content);
else if (readFileSync(file, 'utf8') !== content) throw new Error('Regenerate v3 wire types with npm run api:generate.');
