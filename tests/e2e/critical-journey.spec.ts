import { test, expect, type Page } from '@playwright/test';

function makeTestUser() {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    email: `e2e-user-${suffix}@contextbridge.local`,
    password: 'E2eTestPass123!',
    displayName: 'E2E Test User',
  };
}

async function registerUser(page: Page, user: ReturnType<typeof makeTestUser>) {
  await page.goto('/register');
  await page.locator('#register-name').fill(user.displayName);
  await page.locator('#register-email').fill(user.email);
  await page.locator('#register-password').fill(user.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL('/');
}

async function loginUser(page: Page, user: ReturnType<typeof makeTestUser>) {
  await page.locator('#login-email').fill(user.email);
  await page.locator('#login-password').fill(user.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/');
}

test.describe('ContextBridge Critical User Journey', () => {
  test('auth: register → sign out → sign in → dashboard', async ({ page }) => {
    const user = makeTestUser();
    await registerUser(page, user);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/login');
    await loginUser(page, user);

    await expect(page.getByRole('heading', { name: 'Authenticated Session' })).toBeVisible();
    await expect(page.getByText(`Welcome back, ${user.displayName}.`)).toBeVisible();
  });

  test('navigation: all MVP views load', async ({ page, isMobile }) => {
    await registerUser(page, makeTestUser());

    const views = [
      { label: 'Overview', path: '/' },
      { label: 'Personal Intelligence', path: '/personal' },
      { label: 'Projects & Project DNA', path: '/projects' },
      { label: 'Memory Center', path: '/memories' },
      { label: 'Documents', path: '/documents' },
      { label: 'Context Studio', path: '/context-studio' },
      { label: 'Agent Skills', path: '/skills' },
      { label: 'Working State & Handoff', path: '/working-state' },
      { label: 'Project Workflow', path: '/workflow' },
      { label: 'AI Handoff', path: '/handoff' },
      { label: 'Task History & Outcomes', path: '/outcomes' },
      { label: 'AI Usage & Efficiency', path: '/ai-usage' },
      { label: 'Settings', path: '/settings' },
    ];

    const navigation = page.getByRole('navigation', { name: 'Primary' });
    for (const view of views) {
      if (isMobile) {
        await page.getByRole('button', { name: 'Open navigation' }).click();
      }
      await navigation.getByRole('link', { name: view.label, exact: true }).click();
      await expect(page).toHaveURL(view.path);
      await expect(page.getByRole('heading', { name: view.label, level: 1, exact: true })).toBeVisible();
    }
  });

  test('health: API liveness and readiness visible on dashboard', async ({ page }) => {
    await registerUser(page, makeTestUser());

    await expect(page.getByText('API Liveness', { exact: true })).toBeVisible();
    await expect(page.getByText('PostgreSQL: up · pgvector: installed')).toBeVisible();
  });

  test('documents: upload appears in the list and reports redaction', async ({ page }) => {
    await registerUser(page, makeTestUser());
    await page.goto('/documents');

    const filename = 'upload-regression.md';
    const fakeKey = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
    await page.getByRole('textbox', { name: 'Document filename' }).fill(filename);
    await page.getByRole('textbox', { name: 'Document content' }).fill(`Example key: ${fakeKey}`);
    await page.getByRole('button', { name: 'Upload Document' }).click();

    await expect(page.getByText(`Uploaded "${filename}". Secrets redacted: 1.`)).toBeVisible();
    await expect(page.getByText(filename, { exact: true })).toBeVisible();
  });
});

test('login page renders correctly', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('#login-email')).toBeVisible();
  await expect(page.locator('#login-password')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('mobile: navigation menu toggles after login', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Only mobile layouts have a navigation toggle.');
  await registerUser(page, makeTestUser());

  const navigation = page.getByRole('navigation', { name: 'Primary' });
  const overview = navigation.getByRole('link', { name: 'Overview' });
  await expect(overview).not.toBeInViewport();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(overview).toBeInViewport();
  await expect(navigation.getByRole('link', { name: 'AI Usage & Efficiency' })).toBeVisible();
  await page.getByRole('button', { name: 'Close navigation' }).click();
  await expect(overview).not.toBeInViewport();
});
