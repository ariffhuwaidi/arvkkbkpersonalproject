import type { PatientRecord, PatientType } from '../types';

export interface RecordCardActions {
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleActive: (makeActive: boolean) => void;
  onChangeCategory: (newCategory: PatientType) => void;
}

/**
 * The patient ⋯ menu (view, edit, change category, deactivate, delete),
 * anchored to the button that opened it. Used by the patient list rows.
 * Plain SVG line icons, no emojis.
 */
export function openCardDropdownMenu(
  triggerBtn: HTMLElement,
  record: PatientRecord,
  actions: RecordCardActions
): void {
  const existing = document.getElementById('card-action-dropdown-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'card-action-dropdown-overlay';
  overlay.className = 'sort-dropdown-overlay is-open';
  overlay.style.backgroundColor = 'transparent';

  const menu = document.createElement('div');
  menu.className = 'sort-dropdown-menu is-anchored ios-action-menu';
  menu.style.width = '210px';

  const rect = triggerBtn.getBoundingClientRect();
  let left = rect.right - 210;
  if (left < 10) left = 10;
  let top = rect.bottom + 6;
  if (top + 230 > window.innerHeight && rect.top > 240) {
    top = Math.max(10, rect.top - 230);
  }

  menu.style.position = 'fixed';
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
  menu.style.right = 'auto';
  menu.style.bottom = 'auto';

  const isNew = record.patientType === 'New';
  const newCategoryTarget: PatientType = isNew ? 'Existing' : 'New';
  const isCurrentlyActive = record.isActive !== false;

  menu.innerHTML = `
    <div class="ios-menu-group" role="menu">
      <button type="button" class="ios-menu-item" data-menu-action="view" role="menuitem">
        <svg class="ios-menu-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
          <circle cx="12" cy="12" r="3"></circle>
        </svg>
        <span>View Profile</span>
      </button>

      <button type="button" class="ios-menu-item" data-menu-action="edit" role="menuitem">
        <svg class="ios-menu-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
        </svg>
        <span>Edit Patient</span>
      </button>

      <button type="button" class="ios-menu-item" data-menu-action="category" role="menuitem">
        <svg class="ios-menu-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
          <line x1="7" y1="7" x2="7.01" y2="7"></line>
        </svg>
        <span>Change Category</span>
      </button>

      <button type="button" class="ios-menu-item" data-menu-action="toggle-active" role="menuitem">
        <svg class="ios-menu-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          ${isCurrentlyActive
            ? '<circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line>'
            : '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline>'}
        </svg>
        <span>${isCurrentlyActive ? 'Deactivate Patient' : 'Reactivate Patient'}</span>
      </button>

      <div class="ios-menu-separator"></div>

      <button type="button" class="ios-menu-item is-destructive" data-menu-action="delete" role="menuitem">
        <svg class="ios-menu-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          <line x1="10" y1="11" x2="10" y2="17"></line>
          <line x1="14" y1="11" x2="14" y2="17"></line>
        </svg>
        <span>Delete Patient</span>
      </button>
    </div>
  `;

  overlay.appendChild(menu);
  document.body.appendChild(overlay);

  const closeMenu = () => overlay.remove();

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeMenu();
  });

  menu.querySelectorAll('[data-menu-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      closeMenu();
      const action = btn.getAttribute('data-menu-action');
      if (action === 'view') actions.onView();
      else if (action === 'edit') actions.onEdit();
      else if (action === 'category') actions.onChangeCategory(newCategoryTarget);
      else if (action === 'toggle-active') actions.onToggleActive(!isCurrentlyActive);
      else if (action === 'delete') actions.onDelete();
    });
  });
}
