// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { get, post, copyText } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), copyText: vi.fn() }));
vi.mock('../../api', () => ({ api: { get, post } }));
vi.mock('../../lib/clipboard', () => ({ copyText }));
import McpConnection from './McpConnection';

const savedStatus = {
  available: true,
  tunnelClientInstalled: true,
  localMcpCredentialsSaved: true,
  tunnelId: 'tunnel_6aee75738a388191881ae8e41540cdb9',
  runtimeKeySaved: true,
  configured: true,
  serviceInstalled: true,
  autoStart: true,
  serviceState: 'active',
  tunnelHealthy: true,
  connected: true,
  checkedAt: '2026-11-08T19:00:00.000Z',
};

beforeEach(() => {
  vi.resetAllMocks();
  get.mockResolvedValue(savedStatus);
  post.mockResolvedValue(savedStatus);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Admin → ChatGPT / MCP', () => {
  it('skips overlapping status requests and aborts the active poll on unmount', async () => {
    vi.useFakeTimers();
    let resolve!: (value: typeof savedStatus) => void;
    get.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const { unmount } = render(<McpConnection />);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh status' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(savedStatus); });
    expect(get).toHaveBeenCalledTimes(1);
    get.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(get).toHaveBeenCalledTimes(2);
    const signal = get.mock.calls[1][1].signal as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('ignores a poll invalidated by stop and a subsequent older timestamp', async () => {
    // Freeze the periodic timer and flush the initial render before arming a
    // deferred poll. The test must prove each request was actually dispatched;
    // otherwise a skipped refresh can consume the stop-status mock instead.
    vi.useFakeTimers();
    await act(async () => { render(<McpConnection />); });
    expect(screen.getByText('Tunnel connected', {selector:'h2[role=status]'})).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(1);
    let resolve!: (value: typeof savedStatus) => void;
    get.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh status' })); });
    expect(get).toHaveBeenCalledTimes(2);
    const staleSignal = get.mock.calls[1][1].signal as AbortSignal;
    const stopped = { ...savedStatus, connected: false, serviceState: 'inactive', checkedAt: '2026-11-08T19:01:00.000Z' };
    get.mockResolvedValueOnce(stopped);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop tunnel' })); });
    expect(post).toHaveBeenCalledWith('/api/admin/mcp/stop', {});
    expect(staleSignal.aborted).toBe(true);
    expect(get).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Tunnel offline', {selector:'h2[role=status]'})).toBeTruthy();
    await act(async () => { resolve(savedStatus); });
    expect(screen.getByText('Tunnel offline', {selector:'h2[role=status]'})).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh status' })); });
    expect(get).toHaveBeenCalledTimes(4);
    expect(screen.getByText('Tunnel offline', {selector:'h2[role=status]'})).toBeTruthy();
  });

  it('offers selectable manual copy on failure and announces successful copy', async () => {
    copyText.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await act(async () => { render(<McpConnection />); });
    const button = screen.getByRole('button', { name: 'Copy tunnel ID' });
    expect(button.hasAttribute('disabled')).toBe(false);
    await act(async () => { fireEvent.click(button); });
    expect(copyText).toHaveBeenNthCalledWith(1, savedStatus.tunnelId);
    const manual = screen.getByRole('textbox', { name: 'Tunnel ID for manual copy' }) as HTMLInputElement;
    expect(manual.value).toBe(savedStatus.tunnelId);
    expect(manual.readOnly).toBe(true);
    await act(async () => { fireEvent.click(button); });
    expect(copyText).toHaveBeenNthCalledWith(2, savedStatus.tunnelId);
    expect(screen.getByText('Tunnel ID copied.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Tunnel ID for manual copy' })).toBeNull();
  });
  it('renders the saved tunnel without exposing the API key and shows live connectivity', async () => {
    render(<McpConnection />);
    expect(await screen.findByText('Tunnel connected', {selector:'h2[role=status]'})).toBeTruthy();
    const field = screen.getByPlaceholderText('tunnel_...') as HTMLInputElement;
    expect(field.value).toBe(savedStatus.tunnelId);
    expect(screen.getByText('Saved privately')).toBeTruthy();
    expect(screen.queryByText('sk-proj-secret-forbidden')).toBeNull();
  });

  it('lets an admin replace a stale Patzer password without reentering an OpenAI key', async () => {
    const { findByRole, getByPlaceholderText } = render(<McpConnection />);
    // Wait for the actual conditional control in this render, not a generic
    // status string: CI's slower render could race the status fetch.
    fireEvent.click(await findByRole('button', { name: 'Update Patzer password' }, { timeout: 5000 }));
    const field = getByPlaceholderText('Your Patzer password') as HTMLInputElement;
    fireEvent.change(field, {target: {value: 'new-private-password-123'}});
    fireEvent.click(await findByRole('button', { name: 'Update & reconnect' }, { timeout: 5000 }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/admin/mcp/setup', {
      tunnelId: savedStatus.tunnelId,
      patzerPassword: 'new-private-password-123',
      autoStart: true,
    }));
  });

  it('can reconfigure using saved credentials, without prompting for the key', async () => {
    const { findByRole } = render(<McpConnection />);
    const submit = await findByRole('button', { name: 'Update & reconnect' }, { timeout: 5000 });
    fireEvent.click(submit);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/admin/mcp/setup', {
      tunnelId: savedStatus.tunnelId,
      autoStart: true,
    }));
  });
});
