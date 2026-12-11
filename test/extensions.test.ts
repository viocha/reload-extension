import { describe, expect, test } from 'bun:test';
import { findExtension, parseExtensions } from '../src/lib/extensions.js';

const output = JSON.stringify({ extensions: [
  { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', name: 'Sample Extension', version: '1.9.2', enabled: true },
  { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'Example Extension', version: '1.0.0', enabled: true },
] });

describe('extensions', () => {
  test('解析结构化扩展列表', () => {
    expect(parseExtensions(output)).toEqual([
      {
        id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        name: 'Sample Extension',
        version: '1.9.2',
        enabled: true,
      },
      {
        id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        name: 'Example Extension',
        version: '1.0.0',
        enabled: true,
      },
    ]);
  });

  test('findExtension prefers exact name and supports unique partial name', () => {
    const extensions = parseExtensions(output);
    expect(findExtension(extensions, 'Example Extension').id).toBe(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    );
    expect(findExtension(extensions, 'Example').id).toBe(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    );
  });
});
