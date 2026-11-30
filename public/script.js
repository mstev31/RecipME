/*************************************************************************
 * LAYER 1: STORAGE SERVICE (Cloudflare D1 API + Debounced Auto-Sync)
 *************************************************************************/
const StorageService = {
  currentUser: null,
  db: null,
  _saveTimer: null,
  _pendingSave: false,

  getEmptyDatabase() {
    return {
      idea: [],
      recipe: [],
      step: [],
      ingredient: [],
      recipe_ingredient: [],
      tag: [
        { tag_id: 1, tag_name: "Chicken", is_preset: true },
        { tag_id: 2, tag_name: "Weeknight", is_preset: true },
        { tag_id: 3, tag_name: "Fish", is_preset: true },
        { tag_id: 4, tag_name: "Gluten-Free", is_preset: true },
        { tag_id: 5, tag_name: "Holiday", is_preset: true },
        { tag_id: 6, tag_name: "Vegetarian", is_preset: true }
      ],
      recipe_tag: []
    };
  },

  async init() {
    try {
      const res = await fetch('/api/state', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.authenticated && data.user && data.db) {
          this.currentUser = this.normalizeUser(data.user);
          this.db = data.db;
          return;
        }
      }
      this.currentUser = null;
      this.db = this.getEmptyDatabase();
    } catch (err) {
      console.error("Failed to check active session:", err);
      this.currentUser = null;
      this.db = this.getEmptyDatabase();
    }
  },

  normalizeUser(apiUser) {
    return {
      id: apiUser.guest_id,
      name: apiUser.guest_name,
      isPrepopulated: Boolean(apiUser.is_prepopulated),
      badgeColor: apiUser.badge_color || '#C2410C',
      expiresAt: apiUser.expires_at || null
    };
  },

  async guestLogin(guestName) {
    const res = await fetch('/api/guest-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ name: guestName })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Could not start guest session.');
    }
    this.currentUser = this.normalizeUser(data.user);
    this.db = data.db || this.getEmptyDatabase();
    return this.currentUser;
  },

  async prepopulatedLogin(accountId, key) {
    const res = await fetch('/api/demo-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ accountId, key })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Could not load demo account.');
    }
    this.currentUser = this.normalizeUser(data.user);
    this.db = data.db || this.getEmptyDatabase();
    return this.currentUser;
  },

  async clearSession() {
    await this.flushPendingSave();
    try {
      await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
    } catch (e) {}
    this.currentUser = null;
    this.db = this.getEmptyDatabase();
  },

  commit() {
    if (!this.currentUser || !this.db) return;
    this._pendingSave = true;
    UI.notifyAutosave('Saving...');
    UI.updateNavBadges();

    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this.flushPendingSave();
    }, 350);
  },

  async flushPendingSave() {
    if (!this._pendingSave || !this.currentUser || !this.db) return;
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._pendingSave = false;

    try {
      const res = await fetch('/api/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(this.db)
      });

      const banner = document.getElementById('storage-error-banner');
      if (res.ok) {
        if (banner) banner.classList.add('hidden');
        UI.notifyAutosave('Saved to cloud');
      } else {
        if (banner) banner.classList.remove('hidden');
      }
    } catch (err) {
      const banner = document.getElementById('storage-error-banner');
      if (banner) banner.classList.remove('hidden');
    }
  },

  nextId(tableName, pkField) {
    const rows = (this.db && this.db[tableName]) || [];
    if (rows.length === 0) return 1;
    return Math.max(...rows.map(r => Number(r[pkField]) || 0)) + 1;
  }
};

/*************************************************************************
 * LAYER 2: APPLICATION LOGIC LAYER
 *************************************************************************/
const IdeasManager = {
  getAllIdeas() {
    return [...StorageService.db.idea].sort(
      (a, b) => new Date(b.updated_at) - new Date(a.updated_at)
    );
  },

  getIdeaById(ideaId) {
    return StorageService.db.idea.find(i => i.idea_id === Number(ideaId)) || null;
  },

  createIdea(rawText, explicitTitle = "") {
    const trimmed = (rawText || "").trim();
    const titleTrimmed = (explicitTitle || "").trim();
    if (!trimmed && !titleTrimmed) return null;

    let ideaTitle = titleTrimmed;
    let ideaNote = trimmed;

    if (!ideaTitle) {
      const lines = trimmed.split('\n').map(l => l.trim()).filter(Boolean);
      ideaTitle = lines[0];
      if (lines.length === 1) {
        const dotIndex = trimmed.indexOf('.');
        if (dotIndex > 0 && dotIndex < 55) {
          ideaTitle = trimmed.slice(0, dotIndex).trim();
        }
      } else {
        ideaNote = lines.slice(1).join('\n');
      }
    }

    const now = new Date().toISOString();
    const newIdea = {
      idea_id: StorageService.nextId('idea', 'idea_id'),
      idea_title: ideaTitle,
      idea_note: ideaNote || ideaTitle,
      created_at: now,
      updated_at: now
    };

    StorageService.db.idea.push(newIdea);
    StorageService.commit();
    return newIdea;
  },

  updateIdea(ideaId, fields) {
    const idea = this.getIdeaById(ideaId);
    if (!idea) return;
    if (fields.idea_title !== undefined) idea.idea_title = fields.idea_title;
    if (fields.idea_note !== undefined) idea.idea_note = fields.idea_note;
    idea.updated_at = new Date().toISOString();
    StorageService.commit();
  },

  deleteIdea(ideaId) {
    const id = Number(ideaId);
    StorageService.db.idea = StorageService.db.idea.filter(i => i.idea_id !== id);
    StorageService.db.recipe.forEach(r => {
      if (r.source_idea_id === id) r.source_idea_id = null;
    });
    StorageService.commit();
  },

  turnIdeaIntoRecipe(ideaId) {
    const idea = this.getIdeaById(ideaId);
    if (!idea) return null;

    const now = new Date().toISOString();
    const newRecipe = {
      recipe_id: StorageService.nextId('recipe', 'recipe_id'),
      source_idea_id: idea.idea_id,
      recipe_title: idea.idea_title,
      description: idea.idea_note || idea.idea_title,
      prep_time_min: null,
      cook_time_min: null,
      servings: null,
      difficulty: null,
      personal_notes: "",
      photo_path: "",
      created_at: now,
      updated_at: now
    };

    StorageService.db.recipe.push(newRecipe);
    StorageService.commit();
    return newRecipe;
  }
};

const RecipeManager = {
  calculateTotalTime(prepMin, cookMin) {
    const p = parseInt(prepMin, 10) || 0;
    const c = parseInt(cookMin, 10) || 0;
    return p + c;
  },

  formatIngredientLine(riRow, ingRow) {
    const parts = [];
    if (riRow.quantity !== null && riRow.quantity !== "" && riRow.quantity !== undefined) {
      parts.push(riRow.quantity);
    }
    if (riRow.unit) {
      parts.push(riRow.unit);
    }
    if (ingRow && ingRow.ingredient_name) {
      parts.push(ingRow.ingredient_name);
    }
    return parts.join(" ").trim();
  },

  parseIngredientString(rawLine) {
    const clean = (rawLine || "").trim();
    if (!clean) return null;

    const knownUnits = [
      'lb', 'lbs', 'pound', 'pounds', 'oz', 'ounce', 'ounces',
      'tbsp', 'tablespoon', 'tablespoons', 'tsp', 'teaspoon', 'teaspoons',
      'cup', 'cups', 'clove', 'cloves', 'bunch', 'bunches', 'can', 'cans',
      'pinch', 'dash', 'g', 'kg', 'ml', 'l', 'slice', 'slices', 'piece', 'pieces',
      'c', 'tbs', 'qt', 'pt', 'stick', 'sticks', 'pkg'
    ];

    const match = clean.match(/^(\d+\/\d+|\d+(?:\.\d+)?)?\s*(.*)$/);
    let quantity = null;
    let remainder = clean;

    if (match && match[1]) {
      const qRaw = match[1];
      if (qRaw.includes('/')) {
        const [num, den] = qRaw.split('/').map(Number);
        quantity = den ? Number((num / den).toFixed(2)) : null;
      } else {
        quantity = parseFloat(qRaw);
      }
      remainder = (match[2] || "").trim();
    }

    let unit = "";
    let ingredientName = remainder;

    const words = remainder.split(/\s+/);
    if (words.length > 1 && knownUnits.includes(words[0].toLowerCase().replace(/\./g, ''))) {
      unit = words[0];
      ingredientName = words.slice(1).join(" ").trim();
    }

    if (!ingredientName) {
      ingredientName = clean;
    }

    return { quantity, unit, ingredient_name: ingredientName };
  },

  getHydratedRecipe(recipeId) {
    const id = Number(recipeId);
    const r = StorageService.db.recipe.find(item => item.recipe_id === id);
    if (!r) return null;

    const steps = StorageService.db.step
      .filter(s => s.recipe_id === id)
      .sort((a, b) => a.step_number - b.step_number);

    const recipeIngs = StorageService.db.recipe_ingredient
      .filter(ri => ri.recipe_id === id)
      .sort((a, b) => a.line_order - b.line_order)
      .map(ri => {
        const ing = StorageService.db.ingredient.find(i => i.ingredient_id === ri.ingredient_id);
        return {
          ...ri,
          ingredient_name: ing ? ing.ingredient_name : "",
          formatted: this.formatIngredientLine(ri, ing)
        };
      });

    const tagIds = StorageService.db.recipe_tag
      .filter(rt => rt.recipe_id === id)
      .map(rt => rt.tag_id);

    const tags = StorageService.db.tag.filter(t => tagIds.includes(t.tag_id));

    return {
      ...r,
      total_time_min: this.calculateTotalTime(r.prep_time_min, r.cook_time_min),
      steps,
      ingredients: recipeIngs,
      tags,
      tagIds
    };
  },

  createBlankRecipe() {
    const now = new Date().toISOString();
    const newRecipe = {
      recipe_id: StorageService.nextId('recipe', 'recipe_id'),
      source_idea_id: null,
      recipe_title: "",
      description: "",
      prep_time_min: null,
      cook_time_min: null,
      servings: null,
      difficulty: null,
      personal_notes: "",
      photo_path: "",
      created_at: now,
      updated_at: now
    };
    StorageService.db.recipe.push(newRecipe);
    StorageService.commit();
    return newRecipe;
  },

  duplicateRecipe(recipeId) {
    const source = this.getHydratedRecipe(recipeId);
    if (!source) return null;

    const now = new Date().toISOString();
    const newId = StorageService.nextId('recipe', 'recipe_id');
    const copy = {
      recipe_id: newId,
      source_idea_id: source.source_idea_id,
      recipe_title: `${source.recipe_title || 'Untitled Recipe'} (Copy)`,
      description: source.description,
      prep_time_min: source.prep_time_min,
      cook_time_min: source.cook_time_min,
      servings: source.servings,
      difficulty: source.difficulty,
      personal_notes: source.personal_notes,
      photo_path: source.photo_path,
      created_at: now,
      updated_at: now
    };
    StorageService.db.recipe.push(copy);

    source.ingredients.forEach(ri => {
      StorageService.db.recipe_ingredient.push({
        recipe_id: newId,
        ingredient_id: ri.ingredient_id,
        quantity: ri.quantity,
        unit: ri.unit,
        line_order: ri.line_order
      });
    });

    source.steps.forEach(s => {
      StorageService.db.step.push({
        step_id: StorageService.nextId('step', 'step_id'),
        recipe_id: newId,
        step_number: s.step_number,
        instruction: s.instruction
      });
    });

    source.tagIds.forEach(tagId => {
      StorageService.db.recipe_tag.push({
        recipe_id: newId,
        tag_id: tagId
      });
    });

    StorageService.commit();
    return copy;
  },

  updateRecipeField(recipeId, fieldName, value) {
    const r = StorageService.db.recipe.find(item => item.recipe_id === Number(recipeId));
    if (!r) return;
    r[fieldName] = value;
    r.updated_at = new Date().toISOString();
    StorageService.commit();
  },

  toggleRecipeTag(recipeId, tagId) {
    const rId = Number(recipeId);
    const tId = Number(tagId);
    const idx = StorageService.db.recipe_tag.findIndex(
      rt => rt.recipe_id === rId && rt.tag_id === tId
    );
    if (idx >= 0) {
      StorageService.db.recipe_tag.splice(idx, 1);
    } else {
      StorageService.db.recipe_tag.push({ recipe_id: rId, tag_id: tId });
    }
    this.touchRecipeTimestamp(rId);
    StorageService.commit();
  },

  addCustomTag(tagName, recipeId = null) {
    const clean = (tagName || "").trim();
    if (!clean) return null;

    let tag = StorageService.db.tag.find(
      t => t.tag_name.toLowerCase() === clean.toLowerCase()
    );

    if (!tag) {
      tag = {
        tag_id: StorageService.nextId('tag', 'tag_id'),
        tag_name: clean,
        is_preset: false
      };
      StorageService.db.tag.push(tag);
    }

    if (recipeId !== null) {
      const exists = StorageService.db.recipe_tag.some(
        rt => rt.recipe_id === Number(recipeId) && rt.tag_id === tag.tag_id
      );
      if (!exists) {
        StorageService.db.recipe_tag.push({
          recipe_id: Number(recipeId),
          tag_id: tag.tag_id
        });
      }
      this.touchRecipeTimestamp(Number(recipeId));
    }

    StorageService.commit();
    return tag;
  },

  addIngredientToRecipe(recipeId, rawLine) {
    const rId = Number(recipeId);
    const parsed = this.parseIngredientString(rawLine);
    if (!parsed) return;

    let ing = StorageService.db.ingredient.find(
      i => i.ingredient_name.toLowerCase() === parsed.ingredient_name.toLowerCase()
    );
    if (!ing) {
      ing = {
        ingredient_id: StorageService.nextId('ingredient', 'ingredient_id'),
        ingredient_name: parsed.ingredient_name
      };
      StorageService.db.ingredient.push(ing);
    }

    const existingLines = StorageService.db.recipe_ingredient.filter(ri => ri.recipe_id === rId);
    const maxOrder = existingLines.length > 0 ? Math.max(...existingLines.map(l => l.line_order)) : 0;

    const existingJunction = StorageService.db.recipe_ingredient.find(
      ri => ri.recipe_id === rId && ri.ingredient_id === ing.ingredient_id
    );

    if (existingJunction) {
      existingJunction.quantity = parsed.quantity;
      existingJunction.unit = parsed.unit;
    } else {
      StorageService.db.recipe_ingredient.push({
        recipe_id: rId,
        ingredient_id: ing.ingredient_id,
        quantity: parsed.quantity,
        unit: parsed.unit,
        line_order: maxOrder + 1
      });
    }

    this.touchRecipeTimestamp(rId);
    StorageService.commit();
  },

  // Edit an existing ingredient line in place (keeps its spot in the list)
  updateIngredientLine(recipeId, ingredientId, rawLine) {
    const rId = Number(recipeId);
    const iId = Number(ingredientId);
    const row = StorageService.db.recipe_ingredient.find(
      ri => ri.recipe_id === rId && ri.ingredient_id === iId
    );
    if (!row) return;

    const parsed = this.parseIngredientString(rawLine);
    if (!parsed) {
      this.removeIngredientFromRecipe(rId, iId); // cleared the box = remove the line
      return;
    }

    let ing = StorageService.db.ingredient.find(
      i => i.ingredient_name.toLowerCase() === parsed.ingredient_name.toLowerCase()
    );
    if (!ing) {
      ing = {
        ingredient_id: StorageService.nextId('ingredient', 'ingredient_id'),
        ingredient_name: parsed.ingredient_name
      };
      StorageService.db.ingredient.push(ing);
    }

    // Same ingredient already listed on another line: update that line and drop this one
    const duplicate = StorageService.db.recipe_ingredient.find(
      ri => ri.recipe_id === rId && ri.ingredient_id === ing.ingredient_id && ri !== row
    );
    if (duplicate) {
      duplicate.quantity = parsed.quantity;
      duplicate.unit = parsed.unit;
      this.removeIngredientFromRecipe(rId, iId);
      return;
    }

    row.ingredient_id = ing.ingredient_id;
    row.quantity = parsed.quantity;
    row.unit = parsed.unit;
    this.touchRecipeTimestamp(rId);
    StorageService.commit();
  },

  removeIngredientFromRecipe(recipeId, ingredientId) {
    const rId = Number(recipeId);
    const iId = Number(ingredientId);
    StorageService.db.recipe_ingredient = StorageService.db.recipe_ingredient.filter(
      ri => !(ri.recipe_id === rId && ri.ingredient_id === iId)
    );
    StorageService.db.recipe_ingredient
      .filter(ri => ri.recipe_id === rId)
      .sort((a, b) => a.line_order - b.line_order)
      .forEach((ri, index) => {
        ri.line_order = index + 1;
      });

    this.touchRecipeTimestamp(rId);
    StorageService.commit();
  },

  addStepToRecipe(recipeId, instructionText) {
    const rId = Number(recipeId);
    const clean = (instructionText || "").trim();
    if (!clean) return;

    const existingSteps = StorageService.db.step.filter(s => s.recipe_id === rId);
    const nextStepNumber = existingSteps.length + 1;

    StorageService.db.step.push({
      step_id: StorageService.nextId('step', 'step_id'),
      recipe_id: rId,
      step_number: nextStepNumber,
      instruction: clean
    });

    this.touchRecipeTimestamp(rId);
    StorageService.commit();
  },

  updateStepInstruction(stepId, newText) {
    const step = StorageService.db.step.find(s => s.step_id === Number(stepId));
    if (!step) return;
    step.instruction = newText;
    this.touchRecipeTimestamp(step.recipe_id);
    StorageService.commit();
  },

  removeStep(recipeId, stepId) {
    const rId = Number(recipeId);
    const sId = Number(stepId);
    StorageService.db.step = StorageService.db.step.filter(s => s.step_id !== sId);
    StorageService.db.step
      .filter(s => s.recipe_id === rId)
      .sort((a, b) => a.step_number - b.step_number)
      .forEach((s, idx) => {
        s.step_number = idx + 1;
      });

    this.touchRecipeTimestamp(rId);
    StorageService.commit();
  },

  reorderStep(recipeId, fromIndex, toIndex) {
    const rId = Number(recipeId);
    const steps = StorageService.db.step
      .filter(s => s.recipe_id === rId)
      .sort((a, b) => a.step_number - b.step_number);

    if (fromIndex < 0 || toIndex < 0 || fromIndex >= steps.length || toIndex >= steps.length) {
      return;
    }

    const [moved] = steps.splice(fromIndex, 1);
    steps.splice(toIndex, 0, moved);

    steps.forEach((s, idx) => {
      s.step_number = idx + 1;
    });

    this.touchRecipeTimestamp(rId);
    StorageService.commit();
  },

  isRecipeEmpty(recipeId) {
    const r = this.getHydratedRecipe(recipeId);
    if (!r) return false;
    const hasText = Boolean(
      (r.recipe_title && r.recipe_title.trim()) ||
      (r.description && r.description.trim()) ||
      (r.personal_notes && r.personal_notes.trim()) ||
      (r.photo_path && r.photo_path.trim())
    );
    const hasMeta =
      r.prep_time_min !== null ||
      r.cook_time_min !== null ||
      r.servings !== null ||
      r.difficulty !== null;
    const hasChildren =
      r.ingredients.length > 0 ||
      r.steps.length > 0 ||
      r.tags.length > 0;
    return !hasText && !hasMeta && !hasChildren;
  },

  deleteRecipe(recipeId) {
    const rId = Number(recipeId);
    StorageService.db.recipe = StorageService.db.recipe.filter(r => r.recipe_id !== rId);
    StorageService.db.step = StorageService.db.step.filter(s => s.recipe_id !== rId);
    StorageService.db.recipe_ingredient = StorageService.db.recipe_ingredient.filter(ri => ri.recipe_id !== rId);
    StorageService.db.recipe_tag = StorageService.db.recipe_tag.filter(rt => rt.recipe_id !== rId);
    StorageService.commit();
  },

  touchRecipeTimestamp(recipeId) {
    const r = StorageService.db.recipe.find(item => item.recipe_id === Number(recipeId));
    if (r) r.updated_at = new Date().toISOString();
  }
};

const SearchAndFilter = {
  findRecipes(queryText = "", activeTagId = null) {
    const q = (queryText || "").trim().toLowerCase();
    const allRecipes = StorageService.db.recipe.map(r => RecipeManager.getHydratedRecipe(r.recipe_id));

    return allRecipes
      .filter(recipe => {
        if (activeTagId !== null && !recipe.tagIds.includes(Number(activeTagId))) {
          return false;
        }
        if (!q) return true;
        const titleMatch = (recipe.recipe_title || "").toLowerCase().includes(q);
        const descMatch = (recipe.description || "").toLowerCase().includes(q);
        const notesMatch = (recipe.personal_notes || "").toLowerCase().includes(q);
        const ingMatch = recipe.ingredients.some(
          ing => ing.ingredient_name.toLowerCase().includes(q) || ing.formatted.toLowerCase().includes(q)
        );
        const tagMatch = recipe.tags.some(t => t.tag_name.toLowerCase().includes(q));
        return titleMatch || descMatch || notesMatch || ingMatch || tagMatch;
      })
      .sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  }
};

/*************************************************************************
 * LAYER 3: FULL-WIDTH WEB UI LAYER + GUEST / DEMO SESSION CONTROLLER
 *************************************************************************/
const UI = {
  currentView: 'recipes',
  activeRecipeId: null,
  activeIdeaId: null,
  isNewRecipeMode: false,
  searchQuery: '',
  selectedTagFilterId: null,
  PREFS_KEY: 'recipme_ui_prefs_v1',
  largeTextEnabled: false,
  darkModeEnabled: false,
  draggedStepIndex: null,

  async init() {
    this.loadPreferences();
    await StorageService.init();
    this.syncScreenVisibility();
  },

  loadPreferences() {
    try {
      const saved = localStorage.getItem(this.PREFS_KEY);
      if (saved) {
        const prefs = JSON.parse(saved);
        this.darkModeEnabled = Boolean(prefs.darkModeEnabled);
        this.largeTextEnabled = Boolean(prefs.largeTextEnabled);
      }
    } catch (e) {}
    this.applyPreferences();
  },

  savePreferences() {
    try {
      localStorage.setItem(this.PREFS_KEY, JSON.stringify({
        darkModeEnabled: this.darkModeEnabled,
        largeTextEnabled: this.largeTextEnabled
      }));
    } catch (e) {}
  },

  applyPreferences() {
    document.body.classList.toggle('dark-mode', this.darkModeEnabled);
    document.body.classList.toggle('large-text-mode', this.largeTextEnabled);
    const darkSwitch = document.getElementById('toggle-dark-mode');
    if (darkSwitch) darkSwitch.setAttribute('aria-checked', String(this.darkModeEnabled));
    const textSwitch = document.getElementById('toggle-large-text');
    if (textSwitch) textSwitch.setAttribute('aria-checked', String(this.largeTextEnabled));
  },

  openSettingsModal() {
    this.applyPreferences();
    const modal = document.getElementById('settings-modal');
    if (modal) modal.classList.remove('hidden');
  },

  closeSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (modal) modal.classList.add('hidden');
  },

  toggleDarkMode() {
    this.darkModeEnabled = !this.darkModeEnabled;
    this.applyPreferences();
    this.savePreferences();
  },

  syncScreenVisibility() {
    const loginScreen = document.getElementById('login-screen');
    const authApp = document.getElementById('authenticated-app');

    if (!StorageService.currentUser) {
      if (loginScreen) loginScreen.classList.remove('hidden');
      if (authApp) authApp.classList.add('hidden');
      this.clearLoginMessages();
      return;
    }

    if (loginScreen) loginScreen.classList.add('hidden');
    if (authApp) authApp.classList.remove('hidden');

    if (StorageService.db && StorageService.db.recipe.length > 0) {
      this.activeRecipeId = StorageService.db.recipe[0].recipe_id;
    } else {
      this.activeRecipeId = null;
    }
    this.renderAuthHeader();
    this.updateNavBadges();
    this.render();
  },

  esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },

  showLoginStatus(msg, isError = false) {
    const el = document.getElementById('landing-login-status');
    if (!el) return;
    el.textContent = msg;
    el.className = isError ? 'text-small text-danger font-medium' : 'text-small text-tagGreen font-medium';
    el.classList.remove('hidden');
  },

  clearLoginMessages() {
    const el = document.getElementById('landing-login-status');
    if (el) {
      el.textContent = '';
      el.classList.add('hidden');
    }
  },

  async handleGuestLogin(event) {
    if (event) event.preventDefault();
    const input = document.getElementById('guest-name-input');
    const btn = document.getElementById('btn-guest-start');
    const name = (input ? input.value : '').trim();
    if (!name) {
      this.showLoginStatus('Please enter your name to continue.', true);
      return false;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Opening notebook...';
    }
    try {
      await StorageService.guestLogin(name);
      this.selectedTagFilterId = null;
      this.searchQuery = '';
      this.currentView = 'recipes';
      if (input) input.value = '';
      this.syncScreenVisibility();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      this.showLoginStatus(err.message || 'Could not sign in. Please try again.', true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Start Cooking';
      }
    }
    return false;
  },

  togglePresenterLogin() {
    const panel = document.getElementById('presenter-panel');
    const toggle = document.getElementById('presenter-toggle');
    const opening = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !opening);
    toggle.setAttribute('aria-expanded', String(opening));
    if (opening) document.getElementById('presenter-password').focus();
  },

  showPresenterStatus(msg, isError) {
    const el = document.getElementById('presenter-status');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    el.classList.toggle('text-danger', Boolean(isError));
  },

  async handlePrepopulatedLogin(accountId) {
    const input = document.getElementById('presenter-password');
    const key = input ? input.value : '';
    if (!key) {
      this.showPresenterStatus('Enter the team password first.', true);
      if (input) input.focus();
      return;
    }
    this.showPresenterStatus('Opening notebook...', false);
    try {
      await StorageService.prepopulatedLogin(accountId, key);
      if (input) input.value = '';
      document.getElementById('presenter-status').classList.add('hidden');
      this.selectedTagFilterId = null;
      this.searchQuery = '';
      this.currentView = 'recipes';
      this.syncScreenVisibility();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      this.showPresenterStatus(err.message || 'Could not open the notebook.', true);
    }
  },

  renderAuthHeader() {
    const slot = document.getElementById('auth-header-slot');
    if (!slot) return;
    const user = StorageService.currentUser;

    if (!user) {
      slot.innerHTML = '';
      return;
    }

    slot.innerHTML = `
      <button type="button" onclick="UI.openAuthModal()"
              class="px-3 py-1.5 rounded-full border border-stone-300 bg-white/90 hover:bg-white text-xs sm:text-sm font-medium text-ink min-h-[40px] sm:min-h-[42px] flex items-center gap-2 transition"
              title="Signed in as ${this.esc(user.name)}">
        <span class="w-6 h-6 rounded-full text-white text-xs font-semibold flex items-center justify-center shrink-0"
              style="background-color: ${this.esc(user.badgeColor || '#C2410C')}">
          ${this.esc((user.name || '?').charAt(0).toUpperCase())}
        </span>
        <span class="hidden md:inline">${this.esc(user.name)}</span>
        ${user.isPrepopulated ? '<span class="presenter-pill">Presenter</span>' : ''}
      </button>
    `;
  },

  openAuthModal() {
    const modal = document.getElementById('auth-modal');
    const sub = document.getElementById('account-modal-subtitle');
    if (sub && StorageService.currentUser) {
      const u = StorageService.currentUser;
      sub.textContent = u.isPrepopulated
        ? `Presenter: editing the original ${u.name} notebook. Changes are saved for everyone.`
        : `Signed in as ${u.name} (24-hour guest session)`;
    }
    if (modal) modal.classList.remove('hidden');
  },

  closeAuthModal() {
    const modal = document.getElementById('auth-modal');
    if (modal) modal.classList.add('hidden');
  },

  async logoutToLoginScreen() {
    this.cleanupEmptyActiveRecipe();
    this.closeAuthModal();
    await StorageService.clearSession();
    this.syncScreenVisibility();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  updateNavBadges() {},

  updateNavActiveStyles() {
    const activeTab = (this.currentView === 'ideas') ? 'ideas' : 'recipes';
    const rTab = document.getElementById('nav-tab-recipes');
    const iTab = document.getElementById('nav-tab-ideas');

    if (rTab) {
      rTab.className = activeTab === 'recipes'
        ? "px-3 sm:px-4 py-2 rounded-xl font-semibold text-sm sm:text-base transition flex items-center gap-2 bg-primary text-white shadow-sm"
        : "px-3 sm:px-4 py-2 rounded-xl font-medium text-sm sm:text-base transition flex items-center gap-2 text-ink hover:bg-stone-200/60";
    }
    if (iTab) {
      iTab.className = activeTab === 'ideas'
        ? "px-3 sm:px-4 py-2 rounded-xl font-semibold text-sm sm:text-base transition flex items-center gap-2 bg-primary text-white shadow-sm"
        : "px-3 sm:px-4 py-2 rounded-xl font-medium text-sm sm:text-base transition flex items-center gap-2 text-ink hover:bg-stone-200/60";
    }
  },

  toggleLargeText() {
    this.largeTextEnabled = !this.largeTextEnabled;
    this.applyPreferences();
    this.savePreferences();
  },

  notifyAutosave(label = 'Saved to cloud') {
    document.querySelectorAll('.autosave-indicator').forEach(el => {
      el.textContent = label;
      el.classList.remove('autosave-flash');
      void el.offsetWidth;
      el.classList.add('autosave-flash');
    });
  },

  cleanupEmptyActiveRecipe() {
    if (this.currentView === 'editor' && this.activeRecipeId !== null) {
      if (RecipeManager.isRecipeEmpty(this.activeRecipeId)) {
        RecipeManager.deleteRecipe(this.activeRecipeId);
        return true;
      }
    }
    return false;
  },

  switchTab(tabName) {
    this.scanReview = null;
    this.scaleState = null;
    this.cleanupEmptyActiveRecipe();
    this.currentView = tabName;
    this.render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  openRecipeEditor(recipeId, isNew = false) {
    this.cleanupEmptyActiveRecipe();
    this.activeRecipeId = Number(recipeId);
    this.isNewRecipeMode = isNew;
    this.currentView = 'editor';
    this.render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  openRecipeView(recipeId) {
    if (this.currentView === 'editor' && RecipeManager.isRecipeEmpty(recipeId)) {
      RecipeManager.deleteRecipe(recipeId);
      this.currentView = 'recipes';
      this.render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    this.scanReview = null;
    if (!this.scaleState || this.scaleState.recipeId !== Number(recipeId)) this.scaleState = null;
    this.activeRecipeId = Number(recipeId);
    this.isNewRecipeMode = false;
    this.currentView = 'recipe-view';
    this.render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  // =====================================================================
  // SAVING A NEW RECIPE: whisking bowl while the save reaches the cloud
  // =====================================================================
  // Hop the whisk back into the R from wherever it is mid-stir
  sendWhiskHome(scene) {
    const whisk = scene && scene.querySelector('.bowl-whisk-r');
    const logo = scene && scene.querySelector('.bowl-logo');
    if (!whisk) return Promise.resolve();
    const current = getComputedStyle(whisk).transform;
    const logoNow = logo ? getComputedStyle(logo).transform : 'none';
    whisk.style.animation = 'none';
    whisk.style.transform = current === 'none' ? '' : current;
    if (logo) { logo.style.animation = 'none'; logo.style.transform = logoNow === 'none' ? '' : logoNow; }
    scene.querySelectorAll('.bowl-splash').forEach(el => { el.style.animation = 'none'; el.style.opacity = '0'; });
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !whisk.animate) {
      whisk.style.transform = '';
      if (logo) logo.style.transform = '';
      return Promise.resolve();
    }
    if (logo) logo.animate([{ transform: logoNow }, { transform: 'none' }], { duration: 200, fill: 'forwards' });
    const hop = whisk.animate([
      { transform: current },
      { transform: 'translate(36px, -52px) rotate(70deg)', offset: 0.55 },
      { transform: 'translate(0px, 0px) rotate(0deg)' }
    ], { duration: 450, easing: 'ease-in-out', fill: 'forwards' });
    return hop.finished.catch(() => {});
  },

  bowlSceneHTML() {
    return `<div class="bowl-scene">
        <svg class="bowl-back" viewBox="0 0 220 200" aria-hidden="true">
          <ellipse cx="110" cy="124" rx="100" ry="20" fill="#F4DDB8" stroke="#C2410C" stroke-width="6"/>
          <ellipse cx="110" cy="126" rx="86" ry="13" fill="#EFCF9E"/>
        </svg>
        <div class="bowl-clip">
          <img class="bowl-logo" src="RecipME-R-nowhisk.png" alt="">
          <img class="bowl-whisk-r" src="RecipME-whisk.png" alt="">
        </div>
        <svg class="bowl-front" viewBox="0 0 220 200" aria-hidden="true">
          <ellipse cx="110" cy="196" rx="42" ry="6" fill="#9A3412"/>
          <path d="M10 124 A100 20 0 0 0 210 124 Q 206 192 110 196 Q 14 192 10 124 Z" fill="#C2410C"/>
          <path d="M10 124 A100 20 0 0 0 210 124" fill="none" stroke="#9A3412" stroke-width="3"/>
          <path d="M34 156 Q 110 178 186 156" fill="none" stroke="#F6D9BC" stroke-width="4" stroke-linecap="round" opacity="0.55"/>
        </svg>
        <span class="bowl-splash s1"></span>
        <span class="bowl-splash s2"></span>
        <span class="bowl-splash s3"></span>
      </div>`;
  },

  async finishRecipe(recipeId) {
    const id = Number(recipeId);
    // Editing an existing recipe, or an empty draft: go straight to the recipe page as before
    if (!this.isNewRecipeMode || RecipeManager.isRecipeEmpty(id)) {
      this.openRecipeView(id);
      return;
    }
    if (this.finishing) return;
    this.finishing = true;

    const overlay = document.getElementById('whisk-overlay');
    const sceneHost = document.getElementById('whisk-overlay-scene');
    const text = document.getElementById('whisk-overlay-text');
    sceneHost.innerHTML = this.bowlSceneHTML();
    const scene = sceneHost.querySelector('.bowl-scene');
    scene.classList.add('is-whisking');
    text.textContent = 'Saving your recipe…';
    text.classList.remove('is-saved');
    overlay.classList.remove('hidden');

    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const minTime = reduceMotion ? 500 : 1400;
    await Promise.all([
      StorageService.flushPendingSave(),
      new Promise(resolve => setTimeout(resolve, minTime))
    ]);

    await this.sendWhiskHome(scene);
    scene.classList.remove('is-whisking');
    text.textContent = 'Recipe saved!';
    text.classList.add('is-saved');
    await new Promise(resolve => setTimeout(resolve, reduceMotion ? 300 : 650));

    overlay.classList.add('hidden');
    sceneHost.innerHTML = '';
    this.finishing = false;
    this.openRecipeView(id);
  },

  startNewBlankRecipe() {
    const r = RecipeManager.createBlankRecipe();
    this.openRecipeEditor(r.recipe_id, true);
  },

  handleTurnIdeaIntoRecipe(ideaId) {
    const newRecipe = IdeasManager.turnIdeaIntoRecipe(ideaId);
    if (newRecipe) {
      this.openRecipeEditor(newRecipe.recipe_id, true);
    }
  },

  // =====================================================================
  // SCAN A RECIPE: photo of a handwritten recipe -> new recipe to review
  // =====================================================================
  scanAbort: null,
  scanReview: null, // { recipeId, photo } for the review note in the editor

  openScanPicker() {
    const input = document.getElementById('scan-recipe-input');
    if (!input) return;
    input.value = '';
    input.click();
  },

  // Handwriting needs more detail than dish photos, so keep up to 1600px
  compressScanPhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('read failed'));
      reader.onload = (e) => {
        const img = new Image();
        img.onerror = () => reject(new Error('not an image'));
        img.onload = () => {
          const maxDim = 1600;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
            else { w = Math.round((w * maxDim) / h); h = maxDim; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  },

  setScanModalState(state, message = '') {
    const title = document.getElementById('scan-modal-title');
    const desc = document.getElementById('scan-modal-desc');
    const progress = document.getElementById('scan-modal-progress');
    const actions = document.getElementById('scan-modal-actions');
    const choice = document.getElementById('scan-modal-choice');
    const cancel = document.getElementById('scan-modal-cancel');
    choice.classList.add('hidden');
    if (state === 'choice') {
      const lang = message || 'another language';
      title.textContent = `This recipe is in ${lang}`;
      desc.textContent = 'How would you like to save it?';
      desc.classList.remove('text-danger');
      desc.classList.add('text-muted');
      document.getElementById('scan-choice-keep').textContent = `Keep it in ${lang}`;
      progress.classList.add('hidden');
      actions.classList.add('hidden');
      choice.classList.remove('hidden');
      cancel.textContent = 'Cancel';
    } else if (state === 'reading') {
      title.textContent = 'Reading your recipe';
      desc.textContent = 'This usually takes 10 to 20 seconds.';
      desc.classList.remove('text-danger');
      desc.classList.add('text-muted');
      progress.classList.remove('hidden');
      actions.classList.add('hidden');
      cancel.textContent = 'Cancel';
    } else {
      title.textContent = 'We could not read that photo';
      desc.textContent = message;
      desc.classList.remove('text-muted');
      desc.classList.add('text-danger');
      progress.classList.add('hidden');
      actions.classList.remove('hidden');
      cancel.textContent = 'Close';
    }
  },

  closeScanModal() {
    const modal = document.getElementById('scan-modal');
    if (modal) modal.classList.add('hidden');
  },

  cancelScan() {
    if (this.scanAbort) this.scanAbort.abort();
    this.scanAbort = null;
    this.scanPending = null;
    this.closeScanModal();
  },

  async handleScanPhotoChosen(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    const modal = document.getElementById('scan-modal');
    const preview = document.getElementById('scan-modal-preview');
    modal.classList.remove('hidden');
    this.setScanModalState('reading');

    let photo;
    try {
      photo = await this.compressScanPhoto(file);
    } catch (err) {
      this.setScanModalState('error', 'That file is not a photo. Choose a JPG or PNG picture of the recipe.');
      return;
    }
    preview.src = photo;
    this.runScan(photo);
  },

  scanPending: null, // { photo, recipe, translation } while the cook picks a language

  async runScan(photo) {
    const modal = document.getElementById('scan-modal');
    const preview = document.getElementById('scan-modal-preview');
    modal.classList.remove('hidden');
    preview.src = photo;
    this.setScanModalState('reading');

    if (this.scanAbort) this.scanAbort.abort();
    const controller = new AbortController();
    this.scanAbort = controller;

    try {
      const res = await fetch('/api/scan-recipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ image: photo }),
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok || !data.recipe) {
        this.setScanModalState('error', data.error || 'Something went wrong. Try again in a moment.');
        return;
      }
      this.scanAbort = null;
      if (data.translation) {
        // Card is in another language: let the cook choose before anything is saved
        this.scanPending = { photo, recipe: data.recipe, translation: data.translation };
        this.setScanModalState('choice', data.recipe.original_language);
        return;
      }
      this.closeScanModal();
      this.createRecipeFromScan(data.recipe, photo, null);
    } catch (err) {
      if (err.name === 'AbortError') return;
      this.setScanModalState('error', 'Could not reach the recipe reader. Check your connection and try again.');
    }
  },

  // Turn "1 1/2 cups" or "1½ cups" into "1.5 cups" so the ingredient parser reads the amount
  normalizeScannedAmount(line) {
    const symbols = { '¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 0.33, '⅔': 0.67, '⅛': 0.125 };
    let text = String(line || '').trim();
    text = text.replace(/^(\d+)?\s*([¼½¾⅓⅔⅛])/, (m, whole, sym) => String((Number(whole) || 0) + symbols[sym]));
    text = text.replace(/^(\d+)\s+(\d+)\/(\d+)/, (m, whole, num, den) =>
      Number(den) ? String(Number((Number(whole) + Number(num) / Number(den)).toFixed(2))) : m
    );
    return text;
  },

  chooseScanVersion(which) {
    const pending = this.scanPending;
    if (!pending) return;
    this.scanPending = null;
    this.closeScanModal();
    const versions = { original: pending.recipe, english: pending.translation };
    this.createRecipeFromScan(versions[which], pending.photo, { versions, showing: which });
  },

  // versionInfo: null for English cards, or { versions: {original, english}, showing }
  createRecipeFromScan(scanned, photo, versionInfo) {
    const recipe = RecipeManager.createBlankRecipe();
    const id = recipe.recipe_id;

    RecipeManager.updateRecipeField(id, 'recipe_title', scanned.title || 'Scanned recipe');
    if (scanned.description) RecipeManager.updateRecipeField(id, 'description', scanned.description);
    if (scanned.prep_time_min) RecipeManager.updateRecipeField(id, 'prep_time_min', scanned.prep_time_min);
    if (scanned.cook_time_min) RecipeManager.updateRecipeField(id, 'cook_time_min', scanned.cook_time_min);
    if (scanned.servings) RecipeManager.updateRecipeField(id, 'servings', scanned.servings);

    (scanned.ingredients || []).forEach(line => {
      RecipeManager.addIngredientToRecipe(id, this.normalizeScannedAmount(line));
    });
    (scanned.steps || []).forEach(step => {
      RecipeManager.addStepToRecipe(id, step);
    });

    // The original photo stays in memory only (not saved) so the cook can compare while fixing typos
    this.scanReview = {
      recipeId: id,
      photo,
      showFull: false,
      language: scanned.original_language || 'English',
      versionInfo
    };
    this.openRecipeEditor(id, true);
  },

  toggleScanOriginal() {
    if (!this.scanReview) return;
    this.scanReview.showFull = !this.scanReview.showFull;
    this.render();
  },

  switchScanLanguage() {
    const review = this.scanReview;
    if (!review || !review.versionInfo) return;
    const info = review.versionInfo;
    const next = info.showing === 'english' ? 'original' : 'english';
    RecipeManager.deleteRecipe(review.recipeId);
    this.createRecipeFromScan(info.versions[next], review.photo, { versions: info.versions, showing: next });
  },

  dismissScanReview() {
    this.scanReview = null;
    this.render();
  },

  buildScanReviewNoteHTML(recipeId) {
    const review = this.scanReview;
    if (!review || review.recipeId !== Number(recipeId)) return '';
    const lang = this.esc(review.language);
    let languageLine = '';
    let languageButton = '';
    if (review.versionInfo && review.versionInfo.showing === 'english') {
      languageLine = `<span class="scan-lang-pill">Translated from ${lang}</span>`;
      languageButton = `<button type="button" onclick="UI.switchScanLanguage()" class="text-small underline hover:text-ink">Switch back to ${lang}</button>`;
    } else if (review.versionInfo) {
      languageLine = `<span class="scan-lang-pill">Kept in ${lang}</span>`;
      languageButton = `<button type="button" onclick="UI.switchScanLanguage()" class="text-small underline hover:text-ink">Translate to English</button>`;
    }
    return `
      <div class="space-y-3">
        <div class="scan-review-note">
          <img src="${review.photo}" alt="Your recipe photo" onclick="UI.toggleScanOriginal()" title="Show the full photo">
          <div class="flex-1 min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <p class="text-body font-semibold">Filled in from your photo</p>
              ${languageLine}
            </div>
            <p class="text-small mt-0.5">
              Handwriting is tricky, so check each ingredient and step against your card.
              Words marked [?] were hard to read.
            </p>
            <div class="flex flex-wrap gap-x-4 gap-y-1 mt-2">
              ${languageButton}
              <button type="button" onclick="UI.toggleScanOriginal()" class="text-small underline hover:text-ink">
                ${review.showFull ? 'Hide photo' : 'Show full photo'}
              </button>
              <button type="button" onclick="UI.dismissScanReview()" class="text-small underline hover:text-ink">
                Looks good, hide this
              </button>
            </div>
          </div>
        </div>
        ${review.showFull ? `
          <div class="rounded-xl overflow-hidden border border-stone-200 bg-stone-100">
            <img src="${review.photo}" alt="Your recipe photo, full size" class="w-full max-h-[70vh] object-contain">
          </div>
        ` : ''}
      </div>
    `;
  },

  render() {
    this.updateNavActiveStyles();
    const workspace = document.getElementById('app-workspace');
    if (!workspace) return;

    if (this.currentView === 'editor') {
      workspace.innerHTML = this.buildRecipeEditorCardHTML(this.activeRecipeId);
      return;
    }

    if (this.currentView === 'recipe-view') {
      workspace.innerHTML = this.buildRecipeDetailCardHTML(this.activeRecipeId);
      return;
    }

    if (this.currentView === 'ideas') {
      workspace.innerHTML = this.buildIdeasListColumnHTML();
      return;
    }

    workspace.innerHTML = this.buildRecipesListColumnHTML();
  },

  /* =====================================================================
   * VIEW 1: RECIPES DIRECTORY
   * ===================================================================== */
  buildRecipesListColumnHTML() {
    const allTags = StorageService.db.tag;
    const matchingRecipes = SearchAndFilter.findRecipes(this.searchQuery, this.selectedTagFilterId);
    const ownerName = StorageService.currentUser ? StorageService.currentUser.name : 'My';
    const hasAnyRecipes = StorageService.db.recipe.length > 0;

    return `
      <div class="space-y-8">
        <div class="flex flex-col lg:flex-row lg:items-end justify-between gap-6 pb-6 border-b border-stone-300/80">
          <div>
            <h1 class="text-heading !text-3xl">${this.esc(ownerName)}'s Recipes</h1>
            <p class="text-small mt-1">Search by keyword, ingredient, or tag across your personal cookbook</p>
          </div>

          <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full lg:w-auto">
            <div class="relative w-full sm:w-96">
              <input id="recipe-search-input" type="text"
                     class="recipme-input pr-10"
                     placeholder="Search recipes or ingredients..."
                     value="${this.esc(this.searchQuery)}"
                     oninput="UI.handleSearchInput(this.value)">
              ${this.searchQuery ? `
                <button onclick="UI.handleSearchInput('')"
                        class="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-ink p-1"
                        title="Clear search">
                  X
                </button>
              ` : ''}
            </div>
            <div class="grid grid-cols-2 gap-3 sm:hidden">
              <button onclick="UI.startNewBlankRecipe()" class="btn-main">
                + New recipe
              </button>
              <button onclick="UI.openScanPicker()" class="btn-secondary">
                Scan recipe
              </button>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2.5">
          <span class="text-small mr-2 font-medium">Filter by tag:</span>
          <button onclick="UI.selectTagFilter(null)"
                  class="chip ${this.selectedTagFilterId === null ? 'selected' : ''}">
            ${this.selectedTagFilterId === null ? '<span>&#10003;</span>' : ''}
            <span>All Recipes</span>
          </button>
          ${allTags.map(tag => {
            const isSelected = this.selectedTagFilterId === tag.tag_id;
            return `
              <button onclick="UI.selectTagFilter(${tag.tag_id})"
                      class="chip ${isSelected ? 'selected' : ''}">
                ${isSelected ? '<span>&#10003;</span>' : ''}
                <span>${this.esc(tag.tag_name)}</span>
              </button>
            `;
          }).join('')}
        </div>

        ${!hasAnyRecipes ? `
          <div class="py-16 text-center border-t border-b border-stone-300/70 space-y-4">
            <p class="text-heading">Your personal notebook is ready</p>
            <p class="text-small max-w-md mx-auto">Add your first recipe or jot down a quick cooking idea in the Ideas tab—everything saves live to Cloudflare D1.</p>
            <div class="flex flex-wrap items-center justify-center gap-3 pt-2">
              <button onclick="UI.startNewBlankRecipe()" class="btn-main">+ Add your first recipe</button>
              <button onclick="UI.openScanPicker()" class="btn-secondary">Scan a handwritten recipe</button>
              <button onclick="UI.switchTab('ideas')" class="btn-secondary">Capture a cooking idea</button>
            </div>
          </div>
        ` : matchingRecipes.length === 0 ? `
          <div class="py-16 text-center border-t border-b border-stone-300/70">
            <p class="text-heading mb-2">No recipes match your search</p>
            <p class="text-small mb-6">Try another keyword or clear the active tag filter.</p>
            <button onclick="UI.resetFilters()" class="btn-secondary">
              Show all recipes
            </button>
          </div>
        ` : `
          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-10 pt-2">
            ${matchingRecipes.map(r => `
              <article onclick="UI.openRecipeView(${r.recipe_id})"
                       class="group cursor-pointer flex flex-col justify-between border-t-2 border-stone-800/80 hover:border-primary pt-5 transition-all">
                <div>
                  ${r.photo_path ? `
                    <div class="mb-4 rounded-xl overflow-hidden bg-stone-200 aspect-[16/10]">
                      <img src="${this.esc(r.photo_path)}" alt="${this.esc(r.recipe_title)}"
                           class="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                           onerror="this.parentElement.style.display='none'">
                    </div>
                  ` : ''}

                  <div class="flex items-start justify-between gap-3">
                    <h2 class="text-heading group-hover:text-primary transition-colors">
                      ${this.esc(r.recipe_title || 'Untitled recipe')}
                    </h2>
                    <span class="text-small shrink-0 font-medium text-primary">Open &rarr;</span>
                  </div>

                  ${r.description ? `
                    <p class="text-body text-stone-700 mt-2 line-clamp-3">
                      ${this.esc(r.description)}
                    </p>
                  ` : ''}
                </div>

                <div class="mt-5 pt-3 border-t border-stone-300/60 space-y-3">
                  <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-small">
                    <span>Total: <strong class="text-ink">${r.total_time_min || 0} min</strong></span>
                    ${r.servings ? `<span>&bull; Servings: <strong class="text-ink">${r.servings}</strong></span>` : ''}
                    ${r.difficulty ? `<span>&bull; Difficulty: <strong class="text-ink">${r.difficulty}/5</strong></span>` : ''}
                  </div>

                  ${r.tags.length > 0 ? `
                    <div class="flex flex-wrap gap-1.5">
                      ${r.tags.map(t => `
                        <span class="px-3 py-0.5 rounded-full text-xs font-medium bg-tagGreen text-white">
                          &#10003; ${this.esc(t.tag_name)}
                        </span>
                      `).join('')}
                    </div>
                  ` : ''}
                </div>
              </article>
            `).join('')}
          </div>
        `}
      </div>
    `;
  },

  handleSearchInput(val) {
    this.searchQuery = val;
    this.render();
    const input = document.getElementById('recipe-search-input');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  },

  selectTagFilter(tagId) {
    if (tagId === null) {
      this.selectedTagFilterId = null;
    } else {
      this.selectedTagFilterId = this.selectedTagFilterId === tagId ? null : tagId;
    }
    this.render();
  },

  resetFilters() {
    this.searchQuery = '';
    this.selectedTagFilterId = null;
    this.render();
  },

  /* =====================================================================
   * VIEW 2: IDEAS WORKSPACE
   * ===================================================================== */
  buildIdeasListColumnHTML() {
    const ideas = IdeasManager.getAllIdeas();

    return `
      <div class="space-y-10">
        <div class="flex flex-wrap items-end justify-between gap-4 pb-6 border-b border-stone-300/80">
          <div>
            <h1 class="text-heading !text-3xl">Cooking Ideas</h1>
            <p class="text-small mt-1">Click any idea title to view or edit its note, or turn it into a recipe</p>
          </div>
          <span class="autosave-indicator text-small">Saved to cloud</span>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
          <div class="lg:col-span-4 space-y-4 lg:sticky lg:top-28 pb-6 lg:pb-0 border-b lg:border-b-0 lg:border-r border-stone-300/70 lg:pr-8">
            <h2 class="text-heading">Save a new idea</h2>
            <div>
              <label for="new-idea-title" class="text-small block mb-1">Idea title</label>
              <input id="new-idea-title" type="text" class="recipme-input">
            </div>
            <div>
              <label for="new-idea-note" class="text-small block mb-1">Idea note (copied into recipe description)</label>
              <textarea id="new-idea-note" rows="3" class="recipme-input"></textarea>
            </div>
            <button onclick="UI.handleSaveNewIdea()" class="btn-main w-full">
              Save idea
            </button>
          </div>

          <div class="lg:col-span-8 divide-y divide-stone-300/80 border-t border-b border-stone-300/80">
            ${ideas.length === 0 ? `
              <div class="py-12 text-center">
                <p class="text-body text-muted">No cooking ideas saved yet. Add your first idea on the left!</p>
              </div>
            ` : ideas.map(idea => {
              const isExpanded = this.activeIdeaId === idea.idea_id;
              return `
                <div class="py-5 transition-all">
                  <div class="flex items-center justify-between gap-4">
                    <button type="button"
                            onclick="UI.toggleIdeaNote(${idea.idea_id})"
                            class="flex-1 text-left flex items-center justify-between gap-4 group py-1 focus:outline-none">
                      <span class="text-heading group-hover:text-primary transition-colors">
                        ${this.esc(idea.idea_title || 'Untitled idea')}
                      </span>
                      <span class="text-small text-primary font-medium shrink-0">
                        ${isExpanded ? 'Close note &#9650;' : 'View note &#9660;'}
                      </span>
                    </button>

                    <div class="relative shrink-0">
                      <button onclick="UI.toggleIdeaMenu(${idea.idea_id})"
                              class="btn-icon"
                              title="Idea menu">
                        <span class="font-bold text-xl leading-none">&#8942;</span>
                      </button>
                      <div id="idea-menu-${idea.idea_id}"
                           class="hidden absolute right-0 mt-1.5 w-48 bg-white rounded-xl shadow-lg border border-gray-200 py-1.5 z-20">
                        <button onclick="UI.handleTurnIdeaIntoRecipe(${idea.idea_id})"
                                class="w-full text-left px-4 py-2.5 text-body hover:bg-gray-50 font-medium text-primary">
                          Turn into Recipe
                        </button>
                        <button onclick="UI.openDeleteIdeaModal(${idea.idea_id})"
                                class="w-full text-left px-4 py-2.5 text-body hover:bg-red-50 text-danger">
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>

                  ${isExpanded ? `
                    <div class="mt-5 pt-4 border-t border-stone-300/60 space-y-4">
                      <div>
                        <label class="text-small block mb-1">Idea title</label>
                        <input type="text"
                               value="${this.esc(idea.idea_title)}"
                               aria-label="Idea title"
                               oninput="IdeasManager.updateIdea(${idea.idea_id}, { idea_title: this.value })"
                               class="recipme-input font-semibold">
                      </div>
                      <div>
                        <label class="text-small block mb-1">Idea note</label>
                        <textarea rows="3"
                                  aria-label="Idea note"
                                  oninput="IdeasManager.updateIdea(${idea.idea_id}, { idea_note: this.value })"
                                  class="recipme-input">${this.esc(idea.idea_note)}</textarea>
                      </div>
                      <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <span class="text-small">Automatically copies title &amp; note into a new recipe</span>
                        <button onclick="UI.handleTurnIdeaIntoRecipe(${idea.idea_id})"
                                class="btn-main !min-h-[42px] !py-2 !px-5">
                          Turn into Recipe &rarr;
                        </button>
                      </div>
                    </div>
                  ` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    `;
  },

  toggleIdeaNote(ideaId) {
    const id = Number(ideaId);
    this.activeIdeaId = (this.activeIdeaId === id) ? null : id;
    this.render();
  },

  handleSaveNewIdea() {
    const titleInput = document.getElementById('new-idea-title');
    const noteInput = document.getElementById('new-idea-note');
    const titleVal = titleInput ? titleInput.value.trim() : '';
    const noteVal = noteInput ? noteInput.value.trim() : '';
    if (!titleVal && !noteVal) return;

    IdeasManager.createIdea(noteVal || titleVal, titleVal);
    if (titleInput) titleInput.value = '';
    if (noteInput) noteInput.value = '';
    this.render();
  },

  toggleIdeaMenu(ideaId) {
    const menu = document.getElementById(`idea-menu-${ideaId}`);
    if (menu) menu.classList.toggle('hidden');
  },

  /* =====================================================================
   * VIEW 3: RECIPE EDITOR
   * ===================================================================== */
  buildRecipeEditorCardHTML(recipeId) {
    const recipe = RecipeManager.getHydratedRecipe(recipeId);
    if (!recipe) {
      return `<p class="text-body">Recipe not found.</p>`;
    }
    const allTags = StorageService.db.tag;
    const headingTitle = this.isNewRecipeMode ? 'New recipe' : 'Edit recipe';

    return `
      <div class="space-y-6 sm:space-y-8">
        <div class="flex flex-wrap items-center justify-between gap-3 sm:gap-4 pb-4 sm:pb-5 border-b border-stone-300/80">
          <div class="flex items-center gap-3 sm:gap-4 min-w-0">
            <button type="button" onclick="UI.switchTab('recipes')" class="btn-secondary !px-3.5 sm:!px-4 !py-2 shrink-0">
              <span>&larr;</span>
              <span>Recipes</span>
            </button>
            <h1 class="text-heading !text-xl sm:!text-3xl truncate">${headingTitle}</h1>
          </div>

          <div class="flex items-center gap-2.5 sm:gap-4 ml-auto">
            <span class="autosave-indicator text-small">Saved to cloud</span>

            <div class="relative">
              <button type="button" onclick="UI.toggleEditorMenu()" class="btn-icon" title="Recipe menu">
                <span class="font-bold text-xl leading-none">&#8942;</span>
              </button>
              <div id="editor-kebab-menu" class="hidden absolute right-0 mt-1.5 w-48 bg-white rounded-xl shadow-lg border border-gray-200 py-1.5 z-30">
                <button type="button" onclick="UI.openRecipeView(${recipe.recipe_id})" class="w-full text-left px-4 py-2.5 text-body hover:bg-gray-50">
                  View Recipe
                </button>
                <button type="button" onclick="UI.handleDuplicateRecipe(${recipe.recipe_id})" class="w-full text-left px-4 py-2.5 text-body hover:bg-gray-50">
                  Duplicate
                </button>
                <hr class="my-1 border-gray-100">
                <button type="button" onclick="UI.openDeleteRecipeModal(${recipe.recipe_id})" class="w-full text-left px-4 py-2.5 text-body hover:bg-red-50 text-danger font-medium">
                  Delete
                </button>
              </div>
            </div>

            <button type="button" onclick="UI.finishRecipe(${recipe.recipe_id})" class="btn-main !min-h-[44px] !py-2 !px-6 hidden sm:inline-flex">
              Done
            </button>
          </div>
        </div>

        ${this.buildScanReviewNoteHTML(recipe.recipe_id)}

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          <div class="lg:col-span-5 space-y-6">
            <div class="space-y-4">
              <div>
                <label for="field-recipe-title" class="text-small block mb-1">Recipe title</label>
                <input id="field-recipe-title" type="text"
                       class="recipme-input font-semibold"
                       value="${this.esc(recipe.recipe_title)}"
                       oninput="RecipeManager.updateRecipeField(${recipe.recipe_id}, 'recipe_title', this.value)">
              </div>

              <div>
                <label for="field-recipe-desc" class="text-small block mb-1">Description</label>
                <textarea id="field-recipe-desc" rows="3"
                          class="recipme-input"
                          placeholder="Short description or notes..."
                          oninput="RecipeManager.updateRecipeField(${recipe.recipe_id}, 'description', this.value)">${this.esc(recipe.description)}</textarea>
                ${recipe.source_idea_id ? `
                  <p class="text-small mt-1">Copied from your idea</p>
                ` : ''}
              </div>
            </div>

            <div class="pt-2 border-t border-stone-300/60">
              <div class="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label for="field-prep-time" class="text-small block mb-1">Prep time</label>
                  <div class="relative">
                    <input id="field-prep-time" type="number" min="0" inputmode="numeric"
                           class="recipme-input pr-12"
                           value="${recipe.prep_time_min !== null ? recipe.prep_time_min : ''}"
                           oninput="UI.handleTimeChange(${recipe.recipe_id}, 'prep_time_min', this.value)">
                    <span class="absolute right-3 top-1/2 -translate-y-1/2 text-small pointer-events-none">min</span>
                  </div>
                </div>

                <div>
                  <label for="field-cook-time" class="text-small block mb-1">Cook time</label>
                  <div class="relative">
                    <input id="field-cook-time" type="number" min="0" inputmode="numeric"
                           class="recipme-input pr-12"
                           value="${recipe.cook_time_min !== null ? recipe.cook_time_min : ''}"
                           oninput="UI.handleTimeChange(${recipe.recipe_id}, 'cook_time_min', this.value)">
                    <span class="absolute right-3 top-1/2 -translate-y-1/2 text-small pointer-events-none">min</span>
                  </div>
                </div>

                <div class="col-span-2 sm:col-span-1">
                  <label for="field-servings" class="text-small block mb-1">Servings</label>
                  <input id="field-servings" type="number" min="1" inputmode="numeric"
                         class="recipme-input"
                         value="${recipe.servings !== null ? recipe.servings : ''}"
                         oninput="RecipeManager.updateRecipeField(${recipe.recipe_id}, 'servings', this.value ? parseInt(this.value, 10) : null)">
                </div>
              </div>
              <p id="total-time-display" class="text-small mt-2">
                Total time: ${recipe.total_time_min} min
              </p>
            </div>

            <div class="pt-2 border-t border-stone-300/60">
              <label class="text-small block mb-2">Difficulty (1 = Easy, 5 = Hard)</label>
              <div class="flex flex-wrap items-center gap-3">
                ${[1, 2, 3, 4, 5].map(num => {
                  const isSelected = Number(recipe.difficulty) === num;
                  return `
                    <button type="button"
                            onclick="UI.handleDifficultySelect(${recipe.recipe_id}, ${num})"
                            class="chip-difficulty ${isSelected ? 'selected' : ''}">
                      ${num}
                    </button>
                  `;
                }).join('')}
              </div>
            </div>

            <div class="pt-2 border-t border-stone-300/60">
              <label class="text-small block mb-2">Tags</label>
              <div class="flex flex-wrap gap-2">
                ${allTags.map(tag => {
                  const isSelected = recipe.tagIds.includes(tag.tag_id);
                  return `
                    <button type="button"
                            onclick="UI.handleToggleRecipeTag(${recipe.recipe_id}, ${tag.tag_id})"
                            class="chip ${isSelected ? 'selected' : ''}">
                      ${isSelected ? '<span>&#10003;</span>' : ''}
                      <span>${this.esc(tag.tag_name)}</span>
                    </button>
                  `;
                }).join('')}

                <button type="button"
                        onclick="UI.showNewTagInput()"
                        class="chip border-dashed">
                  + New tag
                </button>
              </div>

              <div id="new-tag-form" class="hidden mt-3 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input id="new-tag-input" type="text" class="recipme-input !py-2 flex-1"
                       placeholder="Type new tag..."
                       onkeydown="if(event.key==='Enter'){event.preventDefault();UI.handleCreateNewTag(${recipe.recipe_id});}">
                <button type="button" onclick="UI.handleCreateNewTag(${recipe.recipe_id})" class="btn-main !min-h-[44px] !py-2 !px-5 shrink-0">
                  Add
                </button>
              </div>
            </div>

            <div class="space-y-5 pt-4 border-t border-stone-300/60">
              <div>
                <label for="field-personal-notes" class="text-heading !text-[18px] block mb-1">Personal Notes</label>
                <p class="text-small mb-2">Your own cooking tips</p>
                <textarea id="field-personal-notes" rows="2"
                          class="recipme-input"
                          placeholder="Add your own family tips or reminders..."
                          oninput="RecipeManager.updateRecipeField(${recipe.recipe_id}, 'personal_notes', this.value)">${this.esc(recipe.personal_notes)}</textarea>
              </div>

              <div>
                <label class="text-heading !text-[18px] block mb-2">Finished Dish Photo</label>
                ${recipe.photo_path ? `
                  <div class="relative rounded-xl overflow-hidden border border-stone-300 mb-3">
                    <img src="${this.esc(recipe.photo_path)}" alt="Finished dish" class="w-full h-52 object-cover">
                    <button type="button"
                            onclick="UI.handleRemovePhoto(${recipe.recipe_id})"
                            class="absolute top-3 right-3 bg-white/95 text-danger px-3 py-1.5 rounded-lg text-xs font-semibold shadow">
                      Remove Photo
                    </button>
                  </div>
                ` : ''}
                <div class="flex flex-wrap items-center gap-2.5">
                  <label class="btn-secondary cursor-pointer">
                    <span>+ Add Photo</span>
                    <input type="file" accept="image/*" class="hidden" onchange="UI.handlePhotoUpload(event, ${recipe.recipe_id})">
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div class="lg:col-span-7 space-y-8 sm:space-y-10 pt-6 lg:pt-0 border-t lg:border-t-0 lg:border-l border-stone-300/70 lg:pl-12">
            <div class="space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h2 class="text-heading">Ingredients</h2>
                ${recipe.ingredients.length > 0 ? '<span class="text-small">Tap an ingredient to edit it</span>' : ''}
              </div>

              ${recipe.ingredients.length === 0 ? `
                <p class="text-small py-2">No ingredients added yet. Type an ingredient below.</p>
              ` : `
                <ul class="divide-y divide-stone-300/70 border-t border-b border-stone-300/70">
                  ${recipe.ingredients.map(ing => `
                    <li class="py-2.5 flex items-center justify-between gap-2.5 sm:gap-3">
                      <input type="text"
                             value="${this.esc(ing.formatted)}"
                             aria-label="Edit ingredient"
                             class="recipme-input flex-1 min-w-0"
                             onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}"
                             onchange="UI.handleEditIngredient(${recipe.recipe_id}, ${ing.ingredient_id}, this.value)">
                      <button type="button"
                              onclick="UI.handleRemoveIngredient(${recipe.recipe_id}, ${ing.ingredient_id})"
                              class="w-10 h-10 shrink-0 rounded-lg text-muted hover:text-danger hover:bg-stone-200/60 flex items-center justify-center text-xl"
                              title="Remove ingredient">
                        &times;
                      </button>
                    </li>
                  `).join('')}
                </ul>
              `}

              <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
                <input id="add-ingredient-input" type="text"
                       class="recipme-input flex-1"
                       placeholder="Type amount and ingredient..."
                       onkeydown="if(event.key==='Enter'){event.preventDefault();UI.handleAddIngredient(${recipe.recipe_id});}">
                <button type="button"
                        onclick="UI.handleAddIngredient(${recipe.recipe_id})"
                        class="btn-secondary shrink-0">
                  + Add ingredient
                </button>
              </div>
            </div>

            <div class="space-y-4 pt-6 border-t border-stone-300/70">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h2 class="text-heading">Cooking Steps</h2>
                <span class="text-small">Drag steps or use Up/Down to reorder</span>
              </div>

              <div id="steps-list" class="divide-y divide-stone-300/70 border-t border-b border-stone-300/70">
                ${recipe.steps.length === 0 ? `
                  <p class="text-small py-4">No steps added yet. Add your first step below.</p>
                ` : recipe.steps.map((step, idx) => `
                  <div draggable="true"
                       ondragstart="UI.onStepDragStart(event, ${idx})"
                       ondragover="UI.onStepDragOver(event)"
                       ondrop="UI.onStepDrop(event, ${recipe.recipe_id}, ${idx})"
                       class="flex items-start gap-2.5 sm:gap-3 py-3.5">
                    <span class="font-bold text-body min-w-[26px] pt-2 text-primary select-none cursor-grab shrink-0" title="Drag to reorder">
                      ${step.step_number}.
                    </span>
                    <textarea rows="2"
                              oninput="RecipeManager.updateStepInstruction(${step.step_id}, this.value)"
                              class="flex-1 min-w-0 recipme-input resize-none">${this.esc(step.instruction)}</textarea>
                    <div class="flex flex-col items-center gap-1 pt-0.5 shrink-0">
                      <button type="button"
                              onclick="UI.moveStep(${recipe.recipe_id}, ${idx}, ${idx - 1})"
                              ${idx === 0 ? 'disabled class="opacity-25 pointer-events-none text-xs p-1.5"' : 'class="text-xs p-1.5 rounded hover:bg-stone-200/70 text-muted"'}
                              title="Move step up">&#9650;</button>
                      <button type="button"
                              onclick="UI.moveStep(${recipe.recipe_id}, ${idx}, ${idx + 1})"
                              ${idx === recipe.steps.length - 1 ? 'disabled class="opacity-25 pointer-events-none text-xs p-1.5"' : 'class="text-xs p-1.5 rounded hover:bg-stone-200/70 text-muted"'}
                              title="Move step down">&#9660;</button>
                      <button type="button"
                              onclick="UI.handleRemoveStep(${recipe.recipe_id}, ${step.step_id})"
                              class="text-muted hover:text-danger text-lg px-2 py-0.5"
                              title="Remove step">&times;</button>
                    </div>
                  </div>
                `).join('')}
              </div>

              <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 pt-1">
                <input id="add-step-input" type="text"
                       class="recipme-input flex-1"
                       placeholder="Type next step..."
                       onkeydown="if(event.key==='Enter'){event.preventDefault();UI.handleAddStep(${recipe.recipe_id});}">
                <button type="button"
                        onclick="UI.handleAddStep(${recipe.recipe_id})"
                        class="btn-secondary shrink-0">
                  + Add step
                </button>
              </div>
            </div>

            <div class="pt-6 border-t border-stone-300/70 flex justify-end">
              <button type="button" onclick="UI.finishRecipe(${recipe.recipe_id})" class="btn-main w-full sm:w-auto sm:min-w-[220px]">
                Done
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  toggleEditorMenu() {
    const menu = document.getElementById('editor-kebab-menu');
    if (menu) menu.classList.toggle('hidden');
  },

  handleTimeChange(recipeId, fieldName, rawVal) {
    const num = rawVal !== '' ? Math.max(0, parseInt(rawVal, 10) || 0) : null;
    RecipeManager.updateRecipeField(recipeId, fieldName, num);
    const r = RecipeManager.getHydratedRecipe(recipeId);
    const totalEl = document.getElementById('total-time-display');
    if (totalEl && r) {
      totalEl.textContent = `Total time: ${r.total_time_min} min`;
    }
  },

  handleDifficultySelect(recipeId, rating) {
    const r = StorageService.db.recipe.find(item => item.recipe_id === Number(recipeId));
    const nextVal = r && r.difficulty === rating ? null : rating;
    RecipeManager.updateRecipeField(recipeId, 'difficulty', nextVal);
    this.render();
  },

  handleToggleRecipeTag(recipeId, tagId) {
    RecipeManager.toggleRecipeTag(recipeId, tagId);
    this.render();
  },

  showNewTagInput() {
    const form = document.getElementById('new-tag-form');
    const input = document.getElementById('new-tag-input');
    if (form) {
      form.classList.toggle('hidden');
      if (!form.classList.contains('hidden') && input) input.focus();
    }
  },

  handleCreateNewTag(recipeId) {
    const input = document.getElementById('new-tag-input');
    if (!input || !input.value.trim()) return;
    RecipeManager.addCustomTag(input.value.trim(), recipeId);
    this.render();
  },

  handleAddIngredient(recipeId) {
    const input = document.getElementById('add-ingredient-input');
    if (!input || !input.value.trim()) return;
    RecipeManager.addIngredientToRecipe(recipeId, input.value);
    this.render();
    const refreshedInput = document.getElementById('add-ingredient-input');
    if (refreshedInput) refreshedInput.focus();
  },

  handleEditIngredient(recipeId, ingredientId, newText) {
    RecipeManager.updateIngredientLine(recipeId, ingredientId, newText);
    this.render();
  },

  handleRemoveIngredient(recipeId, ingredientId) {
    RecipeManager.removeIngredientFromRecipe(recipeId, ingredientId);
    this.render();
  },

  handleAddStep(recipeId) {
    const input = document.getElementById('add-step-input');
    if (!input || !input.value.trim()) return;
    RecipeManager.addStepToRecipe(recipeId, input.value);
    this.render();
    const refreshedInput = document.getElementById('add-step-input');
    if (refreshedInput) refreshedInput.focus();
  },

  handleRemoveStep(recipeId, stepId) {
    RecipeManager.removeStep(recipeId, stepId);
    this.render();
  },

  moveStep(recipeId, fromIndex, toIndex) {
    RecipeManager.reorderStep(recipeId, fromIndex, toIndex);
    this.render();
  },

  onStepDragStart(event, index) {
    this.draggedStepIndex = index;
    event.currentTarget.classList.add('step-dragging');
  },

  onStepDragOver(event) {
    event.preventDefault();
  },

  onStepDrop(event, recipeId, targetIndex) {
    event.preventDefault();
    if (this.draggedStepIndex !== null && this.draggedStepIndex !== targetIndex) {
      RecipeManager.reorderStep(recipeId, this.draggedStepIndex, targetIndex);
      this.draggedStepIndex = null;
      this.render();
    }
  },

  // Compress uploaded photos to max 800px JPEG so D1 stays fast and within row limits
  handlePhotoUpload(event, recipeId) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        // The database keeps photos up to 350,000 characters, so shrink until it fits
        const LIMIT = 340000;
        const attempts = [[800, 0.72], [800, 0.6], [700, 0.55], [600, 0.5], [480, 0.5], [360, 0.45]];
        let compressed = '';
        for (const [maxDim, quality] of attempts) {
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          compressed = canvas.toDataURL('image/jpeg', quality);
          if (compressed.length <= LIMIT) break;
        }
        if (compressed.length > LIMIT) return; // extremely unusual; skip rather than save a broken photo
        RecipeManager.updateRecipeField(recipeId, 'photo_path', compressed);
        this.render();
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  },

  handleRemovePhoto(recipeId) {
    RecipeManager.updateRecipeField(recipeId, 'photo_path', '');
    this.render();
  },

  handleDuplicateRecipe(recipeId) {
    const copy = RecipeManager.duplicateRecipe(recipeId);
    if (copy) {
      this.openRecipeEditor(copy.recipe_id, false);
    }
  },

  /* =====================================================================
   * VIEW 4: RECIPE READING VIEW
   * ===================================================================== */
  buildRecipeDetailCardHTML(recipeId) {
    const recipe = RecipeManager.getHydratedRecipe(recipeId);
    if (!recipe) {
      return `<p class="text-body">Recipe not found.</p>`;
    }

    return `
      <div class="space-y-6 sm:space-y-8">
        <div class="flex flex-wrap items-center justify-between gap-3 sm:gap-4 pb-4 sm:pb-5 border-b border-stone-300/80">
          <button onclick="UI.switchTab('recipes')" class="btn-secondary !px-3.5 sm:!px-4 !py-2">
            <span>&larr;</span>
            <span>Recipes</span>
          </button>

          <span class="text-small hidden md:flex items-center gap-2">
            <span class="w-2.5 h-2.5 rounded-full bg-tagGreen inline-block"></span>
            <span>Synced live to Cloudflare D1</span>
          </span>

          <div class="flex items-center gap-2 sm:gap-2.5 ml-auto md:ml-0">
            <button onclick="UI.openRecipeEditor(${recipe.recipe_id}, false)" class="btn-main !min-h-[42px] !px-4 sm:!px-5 !py-2">
              Edit Recipe
            </button>
            <div class="relative">
              <button onclick="UI.toggleDetailMenu()" class="btn-icon" title="More options">
                <span class="font-bold text-xl leading-none">&#8942;</span>
              </button>
              <div id="detail-kebab-menu" class="hidden absolute right-0 mt-1.5 w-48 bg-white rounded-xl shadow-lg border border-gray-200 py-1.5 z-30">
                <button onclick="UI.openRecipeEditor(${recipe.recipe_id}, false)" class="w-full text-left px-4 py-2.5 text-body hover:bg-gray-50">
                  Edit
                </button>
                <button onclick="UI.handleDuplicateRecipe(${recipe.recipe_id})" class="w-full text-left px-4 py-2.5 text-body hover:bg-gray-50">
                  Duplicate
                </button>
                <hr class="my-1 border-gray-100">
                <button onclick="UI.openDeleteRecipeModal(${recipe.recipe_id})" class="w-full text-left px-4 py-2.5 text-body hover:bg-red-50 text-danger font-medium">
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-center pb-6 sm:pb-8 border-b border-stone-300/80">
          <div class="${recipe.photo_path ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-4">
            <h1 class="text-heading !text-2xl sm:!text-4xl">${this.esc(recipe.recipe_title || 'Untitled Recipe')}</h1>
            ${recipe.description ? `
              <p class="text-body text-stone-700 max-w-3xl">${this.esc(recipe.description)}</p>
            ` : ''}

            ${recipe.tags.length > 0 ? `
              <div class="flex flex-wrap gap-2 pt-1">
                ${recipe.tags.map(t => `
                  <span class="chip selected !min-h-[34px] !py-1 !px-3.5 !text-sm pointer-events-none">
                    &#10003; ${this.esc(t.tag_name)}
                  </span>
                `).join('')}
              </div>
            ` : ''}

            <div class="grid grid-cols-2 sm:grid-cols-5 gap-4 pt-4 border-t border-stone-300/70">
              <div>
                <span class="text-small block">Prep time</span>
                <strong class="text-body font-semibold">${recipe.prep_time_min || 0} min</strong>
              </div>
              <div>
                <span class="text-small block">Cook time</span>
                <strong class="text-body font-semibold">${recipe.cook_time_min || 0} min</strong>
              </div>
              <div>
                <span class="text-small block">Total time</span>
                <strong class="text-body font-semibold text-primary">${recipe.total_time_min} min</strong>
              </div>
              <div>
                <span class="text-small block">Servings</span>
                <strong class="text-body font-semibold ${this.getScaleFactor(recipe) !== 1 && recipe.servings ? 'text-primary' : ''}">${this.getScaledServings(recipe) || '-'}</strong>
              </div>
              <div class="col-span-2 sm:col-span-1">
                <span class="text-small block">Difficulty</span>
                <strong class="text-body font-semibold">${recipe.difficulty ? `${recipe.difficulty} / 5` : '-'}</strong>
              </div>
            </div>
          </div>

          ${recipe.photo_path ? `
            <div class="lg:col-span-5 rounded-2xl overflow-hidden border border-stone-300">
              <img src="${this.esc(recipe.photo_path)}" alt="${this.esc(recipe.recipe_title)}"
                   class="w-full h-56 sm:h-72 object-cover"
                   onerror="this.parentElement.style.display='none'">
            </div>
          ` : ''}
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          <div class="lg:col-span-4 space-y-6 sm:space-y-8">
            <div class="space-y-3">
              <h2 class="text-heading">Ingredients</h2>
              ${recipe.ingredients.length === 0 ? `
                <p class="text-small">No ingredients listed yet.</p>
              ` : `
                ${this.buildScalerHTML(recipe)}
                <ul class="divide-y divide-stone-300/70 border-t border-b border-stone-300/70">
                  ${recipe.ingredients.map(ing => `
                    <li class="py-3 text-body flex items-center gap-3">
                      <span class="w-2 h-2 rounded-full bg-primary shrink-0"></span>
                      <span>${this.esc(this.scaledIngredientText(ing, this.getScaleFactor(recipe)))}</span>
                    </li>
                  `).join('')}
                </ul>
              `}
            </div>

            ${recipe.personal_notes ? `
              <div class="pt-4 border-t-2 border-primary/40">
                <h3 class="text-heading !text-[18px] mb-1.5 text-primary">Personal Notes</h3>
                <p class="text-body text-stone-800">${this.esc(recipe.personal_notes)}</p>
              </div>
            ` : ''}
          </div>

          <div class="lg:col-span-8 pt-6 lg:pt-0 border-t lg:border-t-0 lg:border-l border-stone-300/70 lg:pl-12 space-y-4">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 class="text-heading">Cooking Steps</h2>
              ${recipe.steps.length > 0 ? `
                <button type="button" onclick="UI.startCookMode(${recipe.recipe_id})" class="btn-main w-full sm:w-auto">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"></path></svg>
                  Start cooking
                </button>
              ` : ''}
            </div>
            ${recipe.steps.length === 0 ? `
              <p class="text-small">No instructions added yet.</p>
            ` : `
              <ol class="divide-y divide-stone-300/70 border-t border-b border-stone-300/70">
                ${recipe.steps.map(step => `
                  <li class="flex items-start gap-4 py-5">
                    <span class="w-8 h-8 rounded-full bg-primary text-white font-semibold text-base flex items-center justify-center shrink-0 mt-0.5">
                      ${step.step_number}
                    </span>
                    <p class="text-body flex-1 pt-0.5">${this.esc(step.instruction)}</p>
                  </li>
                `).join('')}
              </ol>
            `}
          </div>
        </div>
      </div>
    `;
  },

  // =====================================================================
  // SERVING SIZE SCALER (display only, never changes the saved recipe)
  // =====================================================================
  scaleState: null, // { recipeId, servings } or { recipeId, factor }

  getScaleFactor(recipe) {
    const st = this.scaleState;
    if (!st || st.recipeId !== recipe.recipe_id) return 1;
    if (st.servings && recipe.servings) return st.servings / recipe.servings;
    return st.factor || 1;
  },

  getScaledServings(recipe) {
    const st = this.scaleState;
    if (st && st.recipeId === recipe.recipe_id && st.servings) return st.servings;
    return recipe.servings ? Math.round(recipe.servings * this.getScaleFactor(recipe) * 100) / 100 : null;
  },

  changeServings(recipeId, delta) {
    const recipe = RecipeManager.getHydratedRecipe(recipeId);
    if (!recipe || !recipe.servings) return;
    const current = this.getScaledServings(recipe) || recipe.servings;
    const next = Math.min(99, Math.max(1, Math.round(current) + delta));
    this.scaleState = { recipeId: recipe.recipe_id, servings: next };
    this.render();
  },

  setScaleFactor(recipeId, factor) {
    this.scaleState = { recipeId: Number(recipeId), factor };
    this.render();
  },

  resetScale() {
    this.scaleState = null;
    this.render();
  },

  // 1.5 -> "1 ½", 0.333 -> "⅓", 2.4 -> "2.4"
  prettyAmount(n) {
    if (!Number.isFinite(n)) return '';
    const fractions = [[0, ''], [1/8, '⅛'], [1/4, '¼'], [1/3, '⅓'], [3/8, '⅜'], [1/2, '½'], [5/8, '⅝'], [2/3, '⅔'], [3/4, '¾'], [7/8, '⅞'], [1, '']];
    let whole = Math.floor(n);
    const rest = n - whole;
    let best = null;
    fractions.forEach(([value, symbol]) => {
      if (Math.abs(rest - value) <= 0.04 && (!best || Math.abs(rest - value) < Math.abs(rest - best[0]))) best = [value, symbol];
    });
    if (!best) return String(Math.round(n * 100) / 100);
    if (best[0] === 1) whole += 1;
    if (!best[1]) return String(whole);
    return whole > 0 ? `${whole} ${best[1]}` : best[1];
  },

  scaledIngredientText(ing, factor) {
    const plural = { cup: 'cups', can: 'cans', stick: 'sticks', clove: 'cloves', slice: 'slices', piece: 'pieces', pinch: 'pinches', lb: 'lbs' };
    const singular = Object.fromEntries(Object.entries(plural).map(([a, b]) => [b, a]));
    const parts = [];
    const qty = ing.quantity === null || ing.quantity === '' || ing.quantity === undefined ? null : Number(ing.quantity);
    let unit = ing.unit || '';
    if (qty !== null && Number.isFinite(qty)) {
      const scaled = qty * factor;
      parts.push(this.prettyAmount(scaled));
      const key = unit.toLowerCase();
      if (scaled > 1 && plural[key]) unit = plural[key];
      if (scaled <= 1 && singular[key]) unit = singular[key];
    }
    if (unit) parts.push(unit);
    if (ing.ingredient_name) parts.push(ing.ingredient_name);
    return parts.join(' ').trim();
  },

  buildScalerHTML(recipe) {
    const factor = this.getScaleFactor(recipe);
    const isScaled = Math.abs(factor - 1) > 0.001;
    const hasAmounts = recipe.ingredients.some(i => i.quantity !== null && i.quantity !== '' && i.quantity !== undefined);
    if (!hasAmounts) return '';

    if (recipe.servings) {
      const shown = this.getScaledServings(recipe);
      return `
        <div class="scaler">
          <span class="text-small">Servings</span>
          <div class="scaler-stepper" role="group" aria-label="Adjust servings">
            <button type="button" onclick="UI.changeServings(${recipe.recipe_id}, -1)" ${shown <= 1 ? 'disabled' : ''} aria-label="Fewer servings">&minus;</button>
            <span aria-live="polite">${shown}</span>
            <button type="button" onclick="UI.changeServings(${recipe.recipe_id}, 1)" ${shown >= 99 ? 'disabled' : ''} aria-label="More servings">+</button>
          </div>
          ${isScaled ? `<button type="button" onclick="UI.resetScale()" class="text-small underline hover:text-ink">Reset to ${recipe.servings}</button>` : ''}
        </div>
      `;
    }

    const options = [[0.5, '½×'], [1, '1×'], [2, '2×'], [3, '3×']];
    return `
      <div class="scaler">
        <span class="text-small">Batch size</span>
        <div class="flex gap-2" role="group" aria-label="Batch size">
          ${options.map(([value, label]) => `
            <button type="button" onclick="UI.setScaleFactor(${recipe.recipe_id}, ${value})"
                    class="scaler-chip ${Math.abs(factor - value) < 0.001 ? 'selected' : ''}">${label}</button>
          `).join('')}
        </div>
      </div>
    `;
  },

  // =====================================================================
  // COOK MODE: full screen, one step at a time, screen stays awake
  // =====================================================================
  cook: null, // { recipeId, index (0 = gather ingredients), checked: Set, showIngredients }
  wakeLock: null,

  async requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => { this.wakeLock = null; this.renderCookMode(); });
        this.renderCookMode();
      }
    } catch (err) {
      this.wakeLock = null; // Some browsers or low battery mode say no; cook mode still works
    }
  },

  startCookMode(recipeId) {
    const recipe = RecipeManager.getHydratedRecipe(recipeId);
    if (!recipe || recipe.steps.length === 0) return;
    this.cook = { recipeId: recipe.recipe_id, index: recipe.ingredients.length ? 0 : 1, checked: new Set(), showIngredients: false };
    document.body.classList.add('cook-mode-open');
    document.getElementById('cook-mode').classList.remove('hidden');
    this.renderCookMode();
    this.requestWakeLock();
    if (!this.cookKeyHandler) {
      this.cookKeyHandler = (e) => {
        if (!this.cook) return;
        if (e.key === 'ArrowRight') this.cookGo(1);
        if (e.key === 'ArrowLeft') this.cookGo(-1);
        if (e.key === 'Escape') this.exitCookMode();
      };
      document.addEventListener('keydown', this.cookKeyHandler);
      document.addEventListener('visibilitychange', () => {
        if (this.cook && document.visibilityState === 'visible' && !this.wakeLock) this.requestWakeLock();
      });
    }
  },

  exitCookMode() {
    this.cook = null;
    if (this.wakeLock) { this.wakeLock.release().catch(() => {}); this.wakeLock = null; }
    document.body.classList.remove('cook-mode-open');
    const el = document.getElementById('cook-mode');
    el.classList.add('hidden');
    el.innerHTML = '';
  },

  cookGo(delta) {
    const recipe = this.cook && RecipeManager.getHydratedRecipe(this.cook.recipeId);
    if (!recipe) return;
    const first = recipe.ingredients.length ? 0 : 1;
    const last = recipe.steps.length + 1; // last = "all done" screen
    this.cook.index = Math.min(last, Math.max(first, this.cook.index + delta));
    this.cook.showIngredients = false;
    this.renderCookMode();
  },

  toggleCookIngredient(i) {
    if (!this.cook) return;
    if (this.cook.checked.has(i)) this.cook.checked.delete(i); else this.cook.checked.add(i);
    this.renderCookMode();
  },

  toggleCookIngredientsPanel() {
    if (!this.cook) return;
    this.cook.showIngredients = !this.cook.showIngredients;
    this.renderCookMode();
  },

  renderCookMode() {
    const el = document.getElementById('cook-mode');
    if (!this.cook || !el) return;
    const recipe = RecipeManager.getHydratedRecipe(this.cook.recipeId);
    if (!recipe) { this.exitCookMode(); return; }

    const factor = this.getScaleFactor(recipe);
    const servings = this.getScaledServings(recipe);
    const total = recipe.steps.length;
    const idx = this.cook.index;
    const isGather = idx === 0;
    const isDone = idx === total + 1;
    const step = !isGather && !isDone ? recipe.steps[idx - 1] : null;
    const progress = isDone ? 100 : isGather ? 0 : Math.round((idx / (total + 1)) * 100);

    const ingredientList = (checkable) => `
      <ul class="cook-ingredients">
        ${recipe.ingredients.map((ing, i) => `
          <li>
            ${checkable ? `
              <button type="button" onclick="UI.toggleCookIngredient(${i})" class="cook-check ${this.cook.checked.has(i) ? 'checked' : ''}" aria-pressed="${this.cook.checked.has(i)}">
                <span class="cook-box" aria-hidden="true">${this.cook.checked.has(i) ? '&#10003;' : ''}</span>
                <span>${this.esc(this.scaledIngredientText(ing, factor))}</span>
              </button>
            ` : `<span class="cook-dot" aria-hidden="true"></span><span>${this.esc(this.scaledIngredientText(ing, factor))}</span>`}
          </li>
        `).join('')}
      </ul>
    `;

    let label = '';
    let body = '';
    if (isGather) {
      label = 'Get ready';
      body = `
        <h2 class="cook-title">Gather your ingredients</h2>
        <p class="cook-sub">${servings ? `For ${servings} servings. ` : ''}Tap each one as you set it out.</p>
        ${ingredientList(true)}
      `;
    } else if (isDone) {
      label = 'Finished';
      body = `
        <div class="cook-done">
          <div class="cook-done-mark" aria-hidden="true">&#10003;</div>
          <h2 class="cook-title">All done!</h2>
          <p class="cook-sub">Enjoy your ${this.esc(recipe.recipe_title || 'recipe')}.</p>
        </div>
      `;
    } else {
      label = `Step ${idx} of ${total}`;
      body = `
        <p class="cook-step-text">${this.esc(step.instruction)}</p>
        ${recipe.ingredients.length ? `
          <button type="button" onclick="UI.toggleCookIngredientsPanel()" class="cook-link">
            ${this.cook.showIngredients ? 'Hide ingredients' : 'Show ingredients'}
          </button>
          ${this.cook.showIngredients ? ingredientList(false) : ''}
        ` : ''}
      `;
    }

    const first = recipe.ingredients.length ? 0 : 1;
    el.innerHTML = `
      <div class="cook-shell" role="dialog" aria-modal="true" aria-label="Cook mode">
        <header class="cook-top">
          <div class="min-w-0">
            <p class="cook-recipe-name">${this.esc(recipe.recipe_title || 'Untitled Recipe')}</p>
            <p class="cook-label">${label}${this.wakeLock ? ' · Screen stays on' : ''}</p>
          </div>
          <button type="button" onclick="UI.exitCookMode()" class="cook-exit" aria-label="Exit cook mode">Exit</button>
        </header>
        <div class="cook-progress" aria-hidden="true"><span style="width:${progress}%"></span></div>
        <main class="cook-main">${body}</main>
        <footer class="cook-footer"><div class="cook-nav">
          <button type="button" onclick="UI.cookGo(-1)" class="btn-secondary cook-nav-btn" ${idx <= first ? 'disabled' : ''}>&larr; Back</button>
          ${isDone
            ? `<button type="button" onclick="UI.exitCookMode()" class="btn-main cook-nav-btn">Back to recipe</button>`
            : `<button type="button" onclick="UI.cookGo(1)" class="btn-main cook-nav-btn">${isGather ? 'Start cooking' : idx === total ? 'Finish' : 'Next'} &rarr;</button>`}
        </div></footer>
      </div>
    `;
  },

  toggleDetailMenu() {
    const menu = document.getElementById('detail-kebab-menu');
    if (menu) menu.classList.toggle('hidden');
  },

  /* =====================================================================
   * DELETE CONFIRMATION MODAL HANDLERS
   * ===================================================================== */
  openDeleteRecipeModal(recipeId) {
    const r = RecipeManager.getHydratedRecipe(recipeId);
    if (!r) return;

    const modal = document.getElementById('delete-modal');
    const titleEl = document.getElementById('delete-modal-title');
    const descEl = document.getElementById('delete-modal-desc');
    const confirmBtn = document.getElementById('btn-confirm-delete');

    titleEl.textContent = "Are you sure you want to delete this recipe?";
    descEl.textContent = `"${r.recipe_title || 'Untitled recipe'}" will be permanently removed from your notebook.`;

    confirmBtn.onclick = () => {
      RecipeManager.deleteRecipe(recipeId);
      this.closeDeleteModal();
      this.switchTab('recipes');
    };

    modal.classList.remove('hidden');
  },

  openDeleteIdeaModal(ideaId) {
    const idea = IdeasManager.getIdeaById(ideaId);
    if (!idea) return;

    const modal = document.getElementById('delete-modal');
    const titleEl = document.getElementById('delete-modal-title');
    const descEl = document.getElementById('delete-modal-desc');
    const confirmBtn = document.getElementById('btn-confirm-delete');

    titleEl.textContent = "Are you sure you want to delete this idea?";
    descEl.textContent = `"${idea.idea_title}" will be removed from your Ideas list.`;

    confirmBtn.onclick = () => {
      IdeasManager.deleteIdea(ideaId);
      this.closeDeleteModal();
      this.render();
    };

    modal.classList.remove('hidden');
  },

  closeDeleteModal() {
    const modal = document.getElementById('delete-modal');
    if (modal) modal.classList.add('hidden');
  }
};

window.UI = UI;

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    UI.closeSettingsModal();
    UI.closeAuthModal();
    UI.closeDeleteModal();
  }
});

window.addEventListener('beforeunload', () => {
  StorageService.flushPendingSave();
});

/* =====================================================================
 * LOGO INTRO: once the app is ready, fly the splash logo into the header
 * ===================================================================== */
const Splash = {
  done: false,
  MIN_MS: 2400, // let the whisk hop out and stir before the R heads to the header

  wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  },

  async finish() {
    if (this.done) return;
    this.done = true;
    const splash = document.getElementById('splash');
    if (!splash) return;
    try { sessionStorage.setItem('recipme_intro_seen', '1'); } catch (e) {}

    const logo = document.getElementById('splash-logo');
    const elapsed = Date.now() - (window.__splashStart || Date.now());
    await this.wait(Math.max(0, this.MIN_MS - elapsed));
    if (!logo.complete) {
      await new Promise(resolve => { logo.onload = resolve; logo.onerror = resolve; setTimeout(resolve, 1500); });
    }

    // The header logo that is showing right now (sign-in page or app header)
    const target = Array.from(document.querySelectorAll('[data-brand-logo]'))
      .find(el => el.offsetParent !== null && el.getBoundingClientRect().width > 0);
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduceMotion || !target || !logo.animate) {
      splash.classList.add('splash-fade');
      setTimeout(() => splash.remove(), 450);
      return;
    }

    // Whisk hops back into the R, then the R (now whole again) takes off
    await UI.sendWhiskHome(splash.querySelector('.bowl-scene'));
    logo.src = 'RecipME-R.png';
    const whiskEl = document.getElementById('splash-whisk');
    if (whiskEl) whiskEl.style.visibility = 'hidden';

    splash.classList.add('splash-leaving');
    const from = logo.getBoundingClientRect();
    const to = target.getBoundingClientRect();
    // The R fills the middle 63% of the square header logo, so aim for exactly that spot
    const R_SHARE = 0.633;
    const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
    const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
    const scale = (to.width * R_SHARE) / from.width;
    target.style.visibility = 'hidden';

    // Arc up past the spot, then drop into place with a tiny overshoot
    const flight = logo.animate([
      { transform: 'translate(0px, 0px) scale(1) rotate(0deg)' },
      { transform: `translate(${dx * 0.55}px, ${dy * 0.55 - 36}px) scale(${(1 + scale) / 2}) rotate(-8deg)`, offset: 0.45 },
      { transform: `translate(${dx}px, ${dy + 5}px) scale(${scale}) rotate(3deg)`, offset: 0.82 },
      { transform: `translate(${dx}px, ${dy}px) scale(${scale}) rotate(0deg)` }
    ], { duration: 780, easing: 'cubic-bezier(0.45, 0, 0.25, 1)', fill: 'forwards' });

    try { await flight.finished; } catch (e) {}
    // The square logo fades in around the R, then takes over
    target.style.opacity = '0';
    target.style.visibility = '';
    target.style.transition = 'opacity 0.2s ease';
    requestAnimationFrame(() => { target.style.opacity = '1'; });
    await this.wait(200);
    target.style.transition = '';
    target.style.opacity = '';
    target.classList.add('logo-land');
    target.addEventListener('animationend', () => target.classList.remove('logo-land'), { once: true });
    splash.remove();
  }
};

async function startApp() {
  setTimeout(() => Splash.finish(), 6000); // safety net if loading stalls
  try {
    await UI.init();
  } finally {
    Splash.finish();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startApp);
} else {
  startApp();
}
