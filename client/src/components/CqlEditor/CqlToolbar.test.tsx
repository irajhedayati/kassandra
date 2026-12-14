// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CqlExecRequest } from '@kassandra/shared';
import { mockApi, ok, queryResult, renderWithProviders, screen, waitFor, within } from '../../test/index.js';
import { CqlEditor } from './CqlEditor.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

/**
 * jsdom has no layout. Make the toolbar 600px wide and as wide as its content
 * says: too wide while it holds the inline buttons, or (with `selectsToo`)
 * while it holds the consistency selectors.
 */
function narrowToolbar({ selectsToo }: { selectsToo: boolean }) {
  const isToolbar = (el: HTMLElement) => el.querySelector(':scope > button[aria-expanded]') !== null;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isToolbar(this) ? 600 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (!isToolbar(this)) return 0;
    const inlineButtons = Array.from(this.querySelectorAll('button')).some((b) => b.textContent === 'Saved queries');
    const selects = this.querySelector('select') !== null;
    return inlineButtons || (selectsToo && selects) ? 900 : 600;
  });
}

const routes = () =>
  mockApi({
    'POST /api/cql': (req) =>
      queryResult({
        success: true,
        rows: [],
        pagingState: null,
        hasMorePages: false,
        consistency: (req.body as CqlExecRequest).consistency ?? 'LOCAL_QUORUM',
      }),
    'POST /api/history': ok({ id: 'h1', profile: 'prod' }),
    'GET /api/history': ok({ entries: [], next_cursor: null }),
  });

const render = () => renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
const more = () => screen.getByRole('button', { name: 'More actions' });
const menu = () => screen.getByRole('menu', { name: 'More actions' });

describe('CqlEditor toolbar in a narrow editor', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps everything inline when it fits', () => {
    routes();
    render();
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'History' })).toBeInTheDocument();
    expect(screen.getByLabelText('Consistency level')).toBeInTheDocument();
  });

  it('moves the buttons into the ⋯ menu first, keeping the selectors and Execute Query', async () => {
    narrowToolbar({ selectsToo: false });
    routes();
    const { user } = render();

    expect(screen.queryByRole('button', { name: 'History' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Consistency level')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Execute Query' })).toBeInTheDocument();

    await user.click(more());
    expect(within(menu()).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Format CQL',
      'Save query',
      'Saved queries',
      'History',
    ]);
  });

  it('moves the selectors in too, as submenus, when that is not enough', async () => {
    narrowToolbar({ selectsToo: true });
    routes();
    const { user } = render();

    expect(screen.queryByLabelText('Consistency level')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Execute Query' })).toBeInTheDocument();

    await user.click(more());
    const consistency = within(menu()).getByRole('menuitem', { name: /Consistency level/ });
    expect(consistency).toHaveAttribute('aria-haspopup', 'menu');
    expect(consistency).toHaveTextContent('Profile default (LOCAL_QUORUM)');
    expect(within(menu()).getByRole('menuitem', { name: /Serial consistency/ })).toHaveTextContent('Serial default');
  });

  it('chooses a level from the submenu and runs with it', async () => {
    narrowToolbar({ selectsToo: true });
    const api = routes();
    const { user } = render();

    await user.click(more());
    await user.click(within(menu()).getByRole('menuitem', { name: /Consistency level/ }));
    const submenu = screen.getByRole('menu', { name: 'Consistency level' });
    expect(within(submenu).getByRole('menuitemradio', { name: 'Profile default (LOCAL_QUORUM)' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await user.click(within(submenu).getByRole('menuitemradio', { name: 'ONE' }));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(more());
    expect(within(menu()).getByRole('menuitem', { name: /Consistency level/ })).toHaveTextContent('ONE');
    await user.keyboard('{Escape}');

    await user.type(screen.getByLabelText('Code editor'), 'SELECT * FROM ks.t');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));
    await waitFor(() => expect(api.calls('POST /api/cql')).toHaveLength(1));
    expect(api.calls('POST /api/cql')[0]!.body).toMatchObject({ consistency: 'ONE' });
  });

  it('runs a menu item and closes the menu', async () => {
    narrowToolbar({ selectsToo: false });
    routes();
    const { user } = render();

    await user.click(more());
    await user.click(within(menu()).getByRole('menuitem', { name: 'History' }));

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(await screen.findByRole('dialog', { name: 'Query history' })).toBeInTheDocument();
  });

  it('disables Format CQL and Save query while the editor is empty', async () => {
    narrowToolbar({ selectsToo: false });
    routes();
    const { user } = render();

    await user.click(more());
    expect(within(menu()).getByRole('menuitem', { name: 'Format CQL' })).toBeDisabled();
    expect(within(menu()).getByRole('menuitem', { name: 'Save query' })).toBeDisabled();
    expect(within(menu()).getByRole('menuitem', { name: 'History' })).toBeEnabled();
  });

  it('is usable from the keyboard', async () => {
    narrowToolbar({ selectsToo: true });
    routes();
    const { user } = render();

    await user.click(more());
    // Opens on the first enabled item (Format CQL and Save query are disabled while empty).
    expect(within(menu()).getByRole('menuitem', { name: 'Saved queries' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(within(menu()).getByRole('menuitem', { name: 'History' })).toHaveFocus();
    await user.keyboard('{ArrowDown}{ArrowRight}');
    const submenu = screen.getByRole('menu', { name: 'Consistency level' });
    expect(within(submenu).getByRole('menuitemradio', { name: 'Profile default (LOCAL_QUORUM)' })).toHaveFocus();
    await user.keyboard('{ArrowDown}{Enter}');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(more()).toHaveFocus();
    await user.click(more());
    expect(within(menu()).getByRole('menuitem', { name: /Consistency level/ })).toHaveTextContent('ANY');

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(more()).toHaveFocus();
  });

  describe('submenu placement', () => {
    /** The submenu's item at `left`..`left + 200`, the submenu 180px wide, in jsdom's 1024px window. */
    function layout(itemLeft: number) {
      const rect = (left: number, top: number, width: number, height: number) =>
        ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return this.dataset.submenu ? rect(itemLeft, 300, 200, 32) : rect(0, 0, 0, 0);
      });
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('aria-label') === 'Serial consistency' ? 180 : 0;
      });
    }

    const openSerial = async (user: ReturnType<typeof render>['user']) => {
      await user.click(more());
      await user.click(within(menu()).getByRole('menuitem', { name: /Serial consistency/ }));
      return screen.getByRole('menu', { name: 'Serial consistency' });
    };

    it('opens to the left of the menu when there is room, outside the clipped main pane', async () => {
      narrowToolbar({ selectsToo: true });
      layout(500);
      routes();
      const { user, container } = render();

      const submenu = await openSerial(user);
      expect(submenu).toHaveStyle({ position: 'fixed', left: '318px', top: '296px' });
      // Rendered over the page, not inside the editor (whose ancestors clip it).
      expect(container.contains(submenu)).toBe(false);
      expect(container.contains(menu())).toBe(false);
    });

    it('opens to the right when the left side has no room', async () => {
      narrowToolbar({ selectsToo: true });
      layout(100);
      routes();
      const { user } = render();

      expect(await openSerial(user)).toHaveStyle({ left: '302px' });
    });

    it('stays inside the window when neither side has room', async () => {
      narrowToolbar({ selectsToo: true });
      layout(150);
      vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(400);
      routes();
      const { user } = render();

      // Right of the item would end at 532px; it is pulled back to 400 - 180 - 8.
      expect(await openSerial(user)).toHaveStyle({ left: '212px' });
    });
  });

  it('closes when clicking outside', async () => {
    narrowToolbar({ selectsToo: false });
    routes();
    const { user } = render();

    await user.click(more());
    await user.click(screen.getByLabelText('Code editor'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
