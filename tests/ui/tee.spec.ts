import { expect, test } from '@playwright/test';

test('the Data tee panel turns the tee on and off and shows the socket and MCP command', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = {
      enabled: false,
      path: '/Users/me/Library/Application Support/Airwolf/tee/airwolf.sock',
      clients: 0,
      error: null as string | null,
      mcp: {
        command: '/Applications/Airwolf.app/Contents/MacOS/Airwolf',
        args: ['/Applications/Airwolf.app/Contents/Resources/app.asar/electron/mcp.cjs'],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    };
    // Like the main process: every change goes to every listener.
    const listeners = new Set<(s: unknown) => void>();
    const notify = (extra = {}) => listeners.forEach((fn) => fn({ ...state, ...extra }));
    let refuse = true;
    (window as any).tee = {
      state: async () => ({ ...state }),
      enable: async () => {
        // The first attempt fails the way a second Airwolf instance would.
        if (refuse) {
          refuse = false;
          return { ...state, error: 'Another Airwolf is already serving the data tee' };
        }
        state.enabled = true;
        state.error = null;
        notify();
        setTimeout(() => notify({ clients: 2 }), 50);
        return { ...state };
      },
      disable: async () => {
        state.enabled = false;
        notify();
        return { ...state };
      },
      finding: async () => {},
      onState: (fn: (s: unknown) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
  });
  await page.goto('/');
  const nav = page.getByRole('button', { name: /^Data tee/ });
  await expect(nav).toContainText('Off');
  await nav.click();
  const dialog = page.getByRole('dialog', { name: 'Data tee' });
  const toggle = dialog.getByRole('checkbox', { name: 'Data tee' });
  await expect(dialog.getByLabel('Tee socket')).toHaveText(/tee\/airwolf\.sock$/);
  await expect(dialog.getByLabel('MCP command')).toHaveText(
    'claude mcp add airwolf -e ELECTRON_RUN_AS_NODE=1 -- /Applications/Airwolf.app/Contents/MacOS/Airwolf /Applications/Airwolf.app/Contents/Resources/app.asar/electron/mcp.cjs',
  );
  await toggle.click();
  await expect(dialog.getByRole('alert')).toHaveText(/already serving/);
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(dialog.getByText('On · 2 clients connected')).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(nav).toContainText('On');
  await nav.click();
  await page.getByRole('dialog', { name: 'Data tee' }).getByRole('checkbox').click();
  await page.getByRole('button', { name: 'Close data tee' }).click();
  await expect(nav).toContainText('Off');
});

test('paths with spaces are quoted in the MCP command', async () => {
  const { claudeMcpCommand } = await import('../../src/components/DataTee');
  expect(
    claudeMcpCommand({
      command: '/Apps/My Airwolf.app/Airwolf',
      args: ["/x/it's/mcp.cjs"],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }),
  ).toBe(
    "claude mcp add airwolf -e ELECTRON_RUN_AS_NODE=1 -- '/Apps/My Airwolf.app/Airwolf' '/x/it'\\''s/mcp.cjs'",
  );
});
