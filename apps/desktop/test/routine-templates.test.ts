import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { DaemonBridge, generateDaemonAuthToken } from '../src/main/daemon-bridge.js';
import {
  fetchDesktopRoutineTemplates,
  installDesktopRoutineTemplate,
  mapDaemonRoutineTemplate,
} from '../src/renderer/routine-templates.js';

describe('Desktop Starter Routine Library Wiring (Wave 20D)', () => {
  it('maps raw daemon starter routine templates cleanly into RoutineTemplateItem', () => {
    const mapped = mapDaemonRoutineTemplate({
      id: 'morning-inbox-triage',
      title: 'Morning Inbox Triage',
      description: 'Guide you through unread messages safely.',
      mode: 'guide',
      category: 'Communication',
      triggerPhrase: 'triage my morning inbox',
      safetyBadge: 'Guide Only · Zero Writes',
      stepDescriptions: ['Open inbox', 'Highlight urgent threads', 'Summarize next actions'],
      installed: false,
    });

    expect(mapped).toEqual({
      id: 'morning-inbox-triage',
      name: 'Morning Inbox Triage',
      description: 'Guide you through unread messages safely.',
      mode: 'guide',
      category: 'Communication',
      voiceTrigger: 'triage my morning inbox',
      safetyLabel: 'Guide Only · Zero Writes',
      stepCount: 3,
      installed: false,
    });
  });

  it('fetches templates and installs idempotently through authenticated DaemonBridge.fetchApi (401-enforcing daemon)', async () => {
    const token = generateDaemonAuthToken();
    const installedIds = new Set<string>();
    const seenRequests: Array<{ method: string; url: string; auth: string; contentType: string; body: string }> = [];

    const templatesFixture = [
      {
        id: 'morning-inbox-triage',
        title: 'Morning Inbox Triage',
        description: 'Review unread messages in Guide Mode.',
        mode: 'guide',
        category: 'Communication',
        triggerPhrase: 'triage my morning inbox',
        safetyBadge: 'Guide Only',
        stepDescriptions: ['Focus mail', 'Highlight urgent items'],
      },
      {
        id: 'clean-downloads-folder',
        title: 'Clean Downloads Folder',
        description: 'Organize downloaded files by type.',
        mode: 'act',
        category: 'Files',
        triggerPhrase: 'clean my downloads',
        safetyBadge: 'Confirm Destructive',
        stepDescriptions: ['Scan ~/Downloads', 'Group archives'],
      },
    ];

    const server = http.createServer((req, res) => {
      const auth = req.headers.authorization ?? '';
      const contentType = req.headers['content-type'] ?? '';
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        seenRequests.push({
          method: req.method ?? 'GET',
          url: req.url ?? '',
          auth,
          contentType,
          body: bodyStr,
        });

        if (auth !== `Bearer ${token}`) {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
          return;
        }

        if (req.method === 'GET' && req.url === '/api/routines/templates') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              ok: true,
              templates: templatesFixture.map((tpl) => ({
                ...tpl,
                installed: installedIds.has(tpl.id),
              })),
            }),
          );
          return;
        }

        if (req.method === 'POST' && req.url === '/api/routines/install-template') {
          const parsed = JSON.parse(bodyStr) as { templateId?: string };
          const id = parsed.templateId ?? '';
          const exists = templatesFixture.some((tpl) => tpl.id === id);
          if (!exists) {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Template not found' }));
            return;
          }
          const alreadyInstalled = installedIds.has(id);
          installedIds.add(id);
          res.writeHead(alreadyInstalled ? 200 : 201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, alreadyInstalled, routine: { id } }));
          return;
        }

        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    const bridge = new DaemonBridge({
      httpUrl: `http://127.0.0.1:${port}`,
      wsUrl: `ws://127.0.0.1:${port}/ws`,
      autoSpawn: false,
      authToken: token,
    });

    try {
      const initial = await fetchDesktopRoutineTemplates((req) => bridge.fetchApi(req));
      expect(initial).toHaveLength(2);
      expect(initial[0]?.id).toBe('morning-inbox-triage');
      expect(initial[0]?.installed).toBe(false);
      expect(initial[1]?.mode).toBe('act');

      const firstInstall = await installDesktopRoutineTemplate('morning-inbox-triage', (req) =>
        bridge.fetchApi(req),
      );
      expect(firstInstall).toEqual({ ok: true, alreadyInstalled: false, status: 201 });

      const secondInstall = await installDesktopRoutineTemplate('morning-inbox-triage', (req) =>
        bridge.fetchApi(req),
      );
      expect(secondInstall).toEqual({ ok: true, alreadyInstalled: true, status: 200 });

      const afterInstall = await fetchDesktopRoutineTemplates((req) => bridge.fetchApi(req));
      expect(afterInstall[0]?.installed).toBe(true);
      expect(afterInstall[1]?.installed).toBe(false);

      expect(seenRequests.every((r) => r.auth === `Bearer ${token}`)).toBe(true);
      expect(seenRequests[1]).toMatchObject({
        method: 'POST',
        url: '/api/routines/install-template',
        contentType: 'application/json',
        body: JSON.stringify({ templateId: 'morning-inbox-triage' }),
      });
    } finally {
      await bridge.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('handles offline daemon gracefully without throwing', async () => {
    const offlineApi = async () => ({ ok: false, status: 0 });
    expect(await fetchDesktopRoutineTemplates(offlineApi)).toEqual([]);
    expect(await installDesktopRoutineTemplate('morning-inbox-triage', offlineApi)).toEqual({
      ok: false,
      alreadyInstalled: false,
      status: 0,
    });
  });
});
