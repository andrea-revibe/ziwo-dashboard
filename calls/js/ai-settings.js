// Gemini API key storage + key-entry UI.
// Key is stored in localStorage under `cx_gemini_key` (shared with the
// RevibeD-main tickets dashboard so a user who has already set it there
// does not need to re-enter it).
//
// Never fetches anything. UI only. call-intelligence.js orchestrates flow.

(function () {
    'use strict';

    const KEY_NAME = 'cx_gemini_key';

    function getKey() {
        try {
            const k = localStorage.getItem(KEY_NAME);
            return k && k.trim() ? k.trim() : null;
        } catch {
            return null;
        }
    }

    function setKey(k) {
        try { localStorage.setItem(KEY_NAME, String(k || '').trim()); } catch {}
    }

    function clearKey() {
        try { localStorage.removeItem(KEY_NAME); } catch {}
    }

    function hasKey() {
        return !!getKey();
    }

    // Returns HTML for the body of the AI modal when the key is missing.
    // After inserting into the DOM, call attachKeyEntryHandlers(onSaved).
    function renderKeyEntryHtml() {
        return `
            <div class="text-center py-6 px-2">
                <div class="w-14 h-14 mx-auto mb-4 rounded-full bg-accent-blue/10 flex items-center justify-center">
                    <i class="fa-solid fa-key text-accent-blue text-xl"></i>
                </div>
                <h3 class="text-lg font-extrabold text-white mb-1">Add your Gemini API key</h3>
                <p class="text-xs text-gray-400 mb-5 max-w-md mx-auto leading-relaxed">
                    Stored only in your browser (localStorage). Never sent anywhere
                    except Google's Generative Language API.
                </p>

                <div class="max-w-md mx-auto">
                    <div class="flex gap-2 mb-3">
                        <input id="aiKeyInput" type="password" placeholder="AIza…"
                            class="flex-1 bg-slate-800 border border-slate-600 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:ring-accent-blue focus:border-accent-blue">
                        <button id="aiKeySaveBtn"
                            class="px-4 py-2 rounded-lg bg-accent-blue hover:bg-blue-600 text-white text-sm font-bold transition-colors">
                            Save
                        </button>
                    </div>
                    <p id="aiKeyError" class="hidden text-xs text-accent-red mb-3"></p>
                    <p class="text-[11px] text-gray-500">
                        Need a key?
                        <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener"
                           class="text-accent-blue hover:underline">Get one in Google AI Studio</a>
                    </p>
                </div>
            </div>
        `;
    }

    function attachKeyEntryHandlers(onSaved) {
        const input = document.getElementById('aiKeyInput');
        const btn = document.getElementById('aiKeySaveBtn');
        const err = document.getElementById('aiKeyError');
        if (!input || !btn) return;

        function showError(msg) {
            err.textContent = msg;
            err.classList.remove('hidden');
        }

        function save() {
            const val = (input.value || '').trim();
            if (!val) {
                showError('Please paste a key.');
                return;
            }
            if (!/^AIza[\w-]{20,}$/.test(val)) {
                showError('That does not look like a Google API key (should start with "AIza").');
                return;
            }
            setKey(val);
            err.classList.add('hidden');
            if (typeof onSaved === 'function') onSaved();
        }

        btn.addEventListener('click', save);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') save();
        });
        setTimeout(() => input.focus(), 50);
    }

    // Small footer control (gear) the modal shows when a key is already set.
    function renderKeyControlsHtml() {
        return `
            <button id="aiKeyEditBtn" class="text-gray-500 hover:text-white text-[11px]">
                <i class="fa-solid fa-gear mr-1"></i>API key
            </button>
        `;
    }

    function attachKeyControlsHandlers(onEdit) {
        const btn = document.getElementById('aiKeyEditBtn');
        if (!btn) return;
        btn.addEventListener('click', () => {
            const current = getKey() || '';
            const masked = current ? current.slice(0, 6) + '…' + current.slice(-4) : '(none)';
            const choice = window.prompt(
                `Current key: ${masked}\n\nType a new key to replace, or "clear" to remove it. Cancel to keep.`,
                ''
            );
            if (choice == null) return;
            const trimmed = choice.trim();
            if (trimmed === '') return;
            if (trimmed.toLowerCase() === 'clear') {
                clearKey();
            } else {
                setKey(trimmed);
            }
            if (typeof onEdit === 'function') onEdit();
        });
    }

    window.AISettings = {
        getKey,
        setKey,
        clearKey,
        hasKey,
        renderKeyEntryHtml,
        attachKeyEntryHandlers,
        renderKeyControlsHtml,
        attachKeyControlsHandlers,
    };
})();
