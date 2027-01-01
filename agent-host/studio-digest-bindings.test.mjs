import { describe, expect, test } from 'bun:test';
import { buildStudioDigest, buildUnboundMediaReminder } from './studio-digest.mjs';

describe('buildUnboundMediaReminder & buildStudioDigest assetBindings handling', () => {
  test('treats host anchor bound via row.assetBindings as bound instead of forcing imageNodeId', () => {
    const canvas = {
      id: 'c1',
      title: 'HappyWan Test',
      revision: 12,
      nodes: [
        { id: 'anchor-1', type: 'image', title: 'Host Anchor', metadata: {} },
        { id: 'vid-1', type: 'video', title: 'Shot 1', metadata: {} },
        { id: 'vid-2', type: 'video', title: 'Shot 2 (B-roll)', metadata: {} },
        {
          id: 'board-1',
          type: 'script',
          title: 'Storyboard',
          metadata: {
            storyboard: {
              rows: [
                { id: 'r1', shotNumber: 1, videoNodeId: 'vid-1', assetBindings: [{ nodeId: 'anchor-1', role: 'character' }] },
                { id: 'r2', shotNumber: 2, videoNodeId: 'vid-2', assetBindings: [] },
              ],
            },
          },
        },
      ],
      connections: [],
    };

    expect(buildUnboundMediaReminder(canvas, ['anchor-1', 'vid-1', 'vid-2'])).toBe('');
    const digest = buildStudioDigest(canvas, []);
    const digestText = typeof digest === 'string' ? digest : (digest?.text || '');
    expect(digestText).not.toContain('不在分镜行里的媒体节点');
  });

  test('treats image wired as reference edge to a storyboard shot node as bound', () => {
    const canvas = {
      id: 'c2',
      title: 'Edge Test',
      revision: 5,
      nodes: [
        { id: 'ref-img', type: 'image', title: 'Style Ref', metadata: {} },
        { id: 'shot-vid', type: 'video', title: 'Shot 1 Video', metadata: {} },
        {
          id: 'board-1',
          type: 'script',
          title: 'Storyboard',
          metadata: {
            storyboard: {
              rows: [{ id: 'r1', shotNumber: 1, videoNodeId: 'shot-vid', assetBindings: [] }],
            },
          },
        },
      ],
      connections: [{ id: 'e1', fromNodeId: 'ref-img', toNodeId: 'shot-vid' }],
    };

    expect(buildUnboundMediaReminder(canvas, ['ref-img', 'shot-vid'])).toBe('');
  });

  test('still reminds when a genuinely unbound generated shot video is created', () => {
    const canvas = {
      id: 'c3',
      title: 'Unbound Shot Test',
      revision: 7,
      nodes: [
        { id: 'orphan-vid', type: 'video', title: 'Shot 3', metadata: {} },
        {
          id: 'board-1',
          type: 'script',
          title: 'Storyboard',
          metadata: {
            storyboard: {
              rows: [{ id: 'r1', shotNumber: 1, plotDescription: 'Intro' }],
            },
          },
        },
      ],
      connections: [],
    };

    const reminder = buildUnboundMediaReminder(canvas, ['orphan-vid']);
    expect(reminder).toContain('orphan-vid');
  });

  test('still reminds when an I2V row with imageNodeId and videoNodeId lacks an image edge', () => {
    const canvas = {
      id: 'c4',
      title: 'Missing Edge Test',
      revision: 8,
      nodes: [
        { id: 'img-1', type: 'image', title: 'Shot 1 Frame', metadata: {} },
        { id: 'vid-1', type: 'video', title: 'Shot 1 Video', metadata: {} },
        {
          id: 'board-1',
          type: 'script',
          title: 'Storyboard',
          metadata: {
            storyboard: {
              rows: [{ id: 'r1', shotNumber: 1, imageNodeId: 'img-1', videoNodeId: 'vid-1' }],
            },
          },
        },
      ],
      connections: [],
    };

    const reminder = buildUnboundMediaReminder(canvas, ['img-1', 'vid-1']);
    expect(reminder).toContain('vid-1');
  });
});
