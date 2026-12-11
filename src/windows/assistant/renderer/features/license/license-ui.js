// Daily-unlock screen. Only ever visible when the build has the lock enabled.

const MESSAGES = {
    none: 'Watch a short ad page to unlock Scorpion until midnight, then paste the code here.',
    expired: 'Your unlock ended at midnight. Unlock again to keep using Scorpion today.',
    banned: 'This device has been blocked. Contact support if you think this is a mistake.',
    clock: "Your computer's date or time looks wrong. Fix it, then reopen Scorpion."
};

export function setupLicenseUi({ windowApi }) {
    const overlay = document.getElementById('license-overlay');
    const message = document.getElementById('license-message');
    const getBtn = document.getElementById('license-get-btn');
    const codeInput = document.getElementById('license-code-input');
    const redeemBtn = document.getElementById('license-redeem-btn');
    const refreshBtn = document.getElementById('license-refresh-btn');
    const errorEl = document.getElementById('license-error');
    const badge = document.getElementById('license-badge');

    if (!overlay || !windowApi?.getLicenseStatus) {
        return;
    }

    function formatTime(ms) {
        return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }

    function render(status) {
        if (!status?.enforced) {
            overlay.classList.add('hidden');
            badge?.classList.add('hidden');
            return;
        }

        if (status.unlocked) {
            overlay.classList.add('hidden');
            if (badge) {
                badge.textContent = status.inGrace
                    ? 'Unlock ended - unlock again before next launch'
                    : `Unlocked until ${formatTime(status.expiresAt)}`;
                badge.classList.remove('hidden');
            }
            return;
        }

        badge?.classList.add('hidden');
        message.textContent = MESSAGES[status.reason] || MESSAGES.none;
        const blocked = status.reason === 'banned' || status.reason === 'clock';
        getBtn.classList.toggle('hidden', blocked);
        codeInput.classList.toggle('hidden', blocked);
        redeemBtn.classList.toggle('hidden', blocked);
        refreshBtn.classList.toggle('hidden', !blocked);
        overlay.classList.remove('hidden');
    }

    function showError(text) {
        errorEl.textContent = text || '';
    }

    getBtn.addEventListener('click', async () => {
        showError('');
        getBtn.disabled = true;
        try {
            const res = await windowApi.startLicenseGate();
            if (!res?.success) {
                showError(res?.error || 'Could not start the unlock.');
            }
        } finally {
            getBtn.disabled = false;
        }
    });

    // After the admin lifts a ban (or the clock is fixed) the user can re-check without restarting.
    refreshBtn.addEventListener('click', async () => {
        showError('');
        refreshBtn.disabled = true;
        try {
            const status = await windowApi.refreshLicense();
            render(status);
            if (!status?.unlocked && status?.reason === 'banned') {
                showError('Still blocked.');
            }
        } finally {
            refreshBtn.disabled = false;
        }
    });

    redeemBtn.addEventListener('click', async () => {
        showError('');
        const code = codeInput.value.trim();
        if (!code) {
            showError('Paste your unlock code first.');
            return;
        }
        redeemBtn.disabled = true;
        try {
            const res = await windowApi.redeemLicenseCode(code);
            if (res?.success) {
                codeInput.value = '';
                render(res.status);
            } else {
                showError(res?.error || 'That code did not work.');
            }
        } finally {
            redeemBtn.disabled = false;
        }
    });

    windowApi.onLicenseStatus?.((status) => render(status));
    windowApi.getLicenseStatus().then(render).catch(() => {});
}
