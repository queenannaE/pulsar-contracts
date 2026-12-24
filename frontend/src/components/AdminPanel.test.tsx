// SPDX-License-Identifier: MIT
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import axe from 'axe-core';
import AdminPanel from './AdminPanel';

// Mock useAdminAuth hook
jest.mock('../hooks/useAdminAuth', () => ({
  useAdminAuth: () => ({
    adminAddress: 'GADMIN1234567890',
    isAdmin: true,
  }),
}));

describe('AdminPanel - merchant deactivation confirmation', () => {
  const mockFetchStats = jest.fn().mockResolvedValue({
    totalMerchants: 1,
    activeMerchants: 1,
    totalPayments: 0,
    totalVolume: '0',
  });

  const mockFetchMerchants = jest.fn().mockResolvedValue([
    {
      id: 'merchant-1',
      name: 'Test Merchant',
      address: 'GMERCHANT1234567890',
      active: true,
      createdAt: '2024-01-01T00:00:00.000Z',
    },
  ]);

  const mockDeactivateMerchant = jest.fn().mockResolvedValue(undefined);
  const mockTriggerCleanup = jest.fn().mockResolvedValue(undefined);

  const renderPanel = () =>
    render(
      <AdminPanel
        adminAddress="GADMIN1234567890"
        fetchStats={mockFetchStats}
        fetchMerchants={mockFetchMerchants}
        deactivateMerchant={mockDeactivateMerchant}
        triggerCleanup={mockTriggerCleanup}
      />
    );

  const goToMerchantsAndLoad = async () => {
    const merchantsTab = screen.getByRole('button', { name: /merchants/i });
    fireEvent.click(merchantsTab);

    const loadButton = await screen.findByRole('button', { name: /load merchants/i });
    fireEvent.click(loadButton);

    await screen.findByText('Test Merchant');
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows a confirmation dialog before deactivation and Cancel prevents the action', async () => {
    renderPanel();
    await goToMerchantsAndLoad();

    const deactivateButton = screen.getByRole('button', { name: /deactivate/i });
    fireEvent.click(deactivateButton);

    // Confirmation dialog should appear with merchant name and warning
    const dialogText = await screen.findByText(/deactivate test merchant\?/i);
    expect(dialogText).toBeInTheDocument();
    expect(screen.getByText(/this cannot be undone from this ui/i)).toBeInTheDocument();

    // Cancel should abort the action
    const cancelButton = screen.getByRole('button', { name: /cancel/i });
    fireEvent.click(cancelButton);

    expect(mockDeactivateMerchant).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.queryByText(/deactivate test merchant\?/i)).not.toBeInTheDocument();
    });
  });

  it('invokes deactivateMerchant when Confirm is clicked', async () => {
    renderPanel();
    await goToMerchantsAndLoad();

    const deactivateButton = screen.getByRole('button', { name: /deactivate/i });
    fireEvent.click(deactivateButton);

    await screen.findByText(/deactivate test merchant\?/i);

    const confirmButton = screen.getByRole('button', { name: /confirm/i });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(mockDeactivateMerchant).toHaveBeenCalledWith('merchant-1');
    });
  });

  describe('confirmation dialog accessibility', () => {
    const openDialog = async () => {
      renderPanel();
      await goToMerchantsAndLoad();

      const deactivateButton = screen.getByRole('button', { name: /deactivate/i });
      fireEvent.click(deactivateButton);

      const dialog = await screen.findByRole('dialog');
      return { deactivateButton, dialog };
    };

    it('exposes role="dialog" with aria-labelledby referencing the title', async () => {
      const { dialog } = await openDialog();

      expect(dialog).toHaveAttribute('role', 'dialog');
      const labelledBy = dialog.getAttribute('aria-labelledby');
      expect(labelledBy).toBeTruthy();

      const title = document.getElementById(labelledBy as string);
      expect(title).toBeInTheDocument();
      expect(title).toHaveTextContent(/deactivate test merchant\?/i);
    });

    it('moves focus to the first interactive element when the dialog opens', async () => {
      const { dialog } = await openDialog();

      const focusable = dialog.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      expect(focusable.length).toBeGreaterThan(0);
      expect(focusable[0]).toHaveFocus();
    });

    it('returns focus to the trigger when Cancel closes the dialog', async () => {
      const { deactivateButton } = await openDialog();

      fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(deactivateButton).toHaveFocus();
    });

    it('returns focus to the trigger when Confirm closes the dialog', async () => {
      const { deactivateButton } = await openDialog();

      fireEvent.click(screen.getByRole('button', { name: /confirm/i }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(deactivateButton).toHaveFocus();
    });

    it('traps focus within the dialog with Tab and Shift+Tab', async () => {
      const { dialog } = await openDialog();

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
      );
      expect(focusable.length).toBeGreaterThan(1);

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      // Focus starts on the first element
      expect(first).toHaveFocus();

      // Shift+Tab from the first element wraps to the last
      fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
      expect(last).toHaveFocus();

      // Tab from the last element wraps back to the first
      fireEvent.keyDown(last, { key: 'Tab' });
      expect(first).toHaveFocus();

      // Tab from a middle element moves to the next element inside the dialog
      if (focusable.length > 2) {
        fireEvent.keyDown(first, { key: 'Tab' });
        expect(focusable[1]).toHaveFocus();
      }
    });

    it('passes an axe-core scan while the dialog is open', async () => {
      const { dialog } = await openDialog();

      const results = await axe.run(dialog);
      expect(results.violations).toEqual([]);
    });
  });
});

describe('AdminPanel - URL-driven tab selection', () => {
  const mockFetchStats = jest.fn().mockResolvedValue({
    totalMerchants: 0,
    activeMerchants: 0,
    totalPayments: 0,
    totalVolume: '0',
  });

  const mockFetchMerchants = jest.fn().mockResolvedValue([]);
  const mockDeactivateMerchant = jest.fn().mockResolvedValue(undefined);
  const mockTriggerCleanup = jest.fn().mockResolvedValue(undefined);

  const renderPanel = () =>
    render(
      <AdminPanel
        adminAddress="GADMIN1234567890"
        fetchStats={mockFetchStats}
        fetchMerchants={mockFetchMerchants}
        deactivateMerchant={mockDeactivateMerchant}
        triggerCleanup={mockTriggerCleanup}
      />
    );

  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/');
  });

  it('reads the initial tab from the URL query param on mount', () => {
    window.history.replaceState({}, '', '/?tab=merchants');
    renderPanel();

    const merchantsTab = screen.getByRole('button', { name: /merchants/i });
    expect(merchantsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /load merchants/i })).toBeInTheDocument();
  });

  it('updates the URL query param when the tab changes', () => {
    window.history.replaceState({}, '', '/?tab=stats');
    renderPanel();

    const merchantsTab = screen.getByRole('button', { name: /merchants/i });
    fireEvent.click(merchantsTab);

    expect(new URLSearchParams(window.location.search).get('tab')).toBe('merchants');

    const logTab = screen.getByRole('button', { name: /log/i });
    fireEvent.click(logTab);

    expect(new URLSearchParams(window.location.search).get('tab')).toBe('log');
  });
});