// Task Manager Extended – talks directly to the Supabase auto-generated REST API (PostgREST).
// Two related tables: categories (1) ----< (many) tasks, linked by tasks.category_id.
// Configuration (project URL + publishable key) is loaded from config.json.

let config = null;
let editingId = null;   // id of the task currently being edited, or null when adding
let categories = [];    // categories loaded from the database (used to fill the <select>s)

// Category form
const categoryForm = document.getElementById('category-form');
const categoryNameInput = document.getElementById('category-name');
const categorySubmit = document.getElementById('category-submit');
const categoryList = document.getElementById('category-list');

// Task form
const form = document.getElementById('task-form');
const titleInput = document.getElementById('task-title');
const descriptionInput = document.getElementById('task-description');
const taskCategorySelect = document.getElementById('task-category');
const submitButton = document.getElementById('task-submit');
const cancelButton = document.getElementById('task-cancel');
const formHeading = document.getElementById('form-heading');

// Filters, list, messages
const filterCategory = document.getElementById('filter-category');
const filterStatus = document.getElementById('filter-status');
const filterReset = document.getElementById('filter-reset');
const taskList = document.getElementById('task-list');
const statusMessage = document.getElementById('status-message');
const lastRequest = document.getElementById('last-request');

// ---------- helpers ----------

function showStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.className = isError ? 'error' : 'success';
}

// Base URL of the REST API, e.g. https://abcd.supabase.co/rest/v1/
function apiUrl(path) {
  return `${config.supabaseUrl.replace(/\/$/, '')}/rest/v1/${path}`;
}

function headers(extra = {}) {
  const h = {
    apikey: config.supabasePublishableKey,
    'Content-Type': 'application/json',
    ...extra,
  };
  // Legacy anon keys are JWTs (start with "eyJ") and are also sent as a Bearer token.
  // New sb_publishable_ keys only need the apikey header.
  if (config.supabasePublishableKey.startsWith('eyJ')) {
    h.Authorization = `Bearer ${config.supabasePublishableKey}`;
  }
  return h;
}

// Shows the most recent REST requests (newest first): method + full URL,
// JSON body and response status. Never shows the key. A history is kept
// because every POST/PATCH/DELETE is followed by a GET that reloads the list.
const requestLog = [];
const REQUEST_LOG_SIZE = 5;

function showLastRequest(method, url, body, statusCode) {
  // Called twice per request: before fetch (no status) and after (with status).
  if (statusCode === undefined) {
    requestLog.unshift({ method, url, body });
    if (requestLog.length > REQUEST_LOG_SIZE) requestLog.pop();
  } else {
    const entry = requestLog.find((e) => e.method === method && e.url === url && e.status === undefined);
    if (entry) entry.status = statusCode;
  }
  lastRequest.textContent = requestLog
    .map((e) => {
      let text = `${e.method} ${e.url}`;
      if (e.body) text += `\nBody: ${JSON.stringify(e.body)}`;
      text += `\nResponse status: ${e.status ?? '...'}`;
      return text;
    })
    .join('\n\n');
}

// Generic REST call. "path" contains the table name and the query string,
// e.g. request('GET', 'categories?select=*').
async function request(method, path, body, extraHeaders = {}) {
  const url = apiUrl(path);
  showLastRequest(method, url, body);
  const response = await fetch(url, {
    method,
    headers: headers(extraHeaders),
    body: body ? JSON.stringify(body) : undefined,
  });
  showLastRequest(method, url, body, response.status);
  if (!response.ok) {
    let details = '';
    try {
      const err = await response.json();
      details = err.message || JSON.stringify(err);
    } catch {
      details = response.statusText;
    }
    throw new Error(`${method} failed (${response.status}): ${details}`);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

// ---------- REST operations: categories ----------

// GET /categories?select=*&order=name.asc
const getCategories = () => request('GET', 'categories?select=*&order=name.asc');

// POST /categories   body: { "name": "Sport" }
const createCategory = (name) =>
  request('POST', 'categories', { name }, { Prefer: 'return=representation' });

// ---------- REST operations: tasks ----------

// GET /tasks?select=*,categories(name)&order=id.asc
//   + optional &category_id=eq.1        (filter by category)
//   + optional &completed=eq.false      (filter by status)
// "categories(name)" asks Supabase to join the related category through the
// foreign key, so every task comes back as { ..., categories: { name: "Work" } }.
function getTasks(filters = {}) {
  let path = 'tasks?select=*,categories(name)&order=id.asc';
  if (filters.categoryId) {
    path += `&category_id=eq.${encodeURIComponent(filters.categoryId)}`;
  }
  if (filters.completed === 'true' || filters.completed === 'false') {
    path += `&completed=eq.${filters.completed}`;
  }
  return request('GET', path);
}

// GET /tasks?id=eq.1&select=*,categories(name)
async function getTaskById(id) {
  const rows = await request('GET', `tasks?id=eq.${id}&select=*,categories(name)`);
  if (!rows || rows.length === 0) throw new Error(`Task ${id} not found`);
  return rows[0];
}

// POST /tasks   body: { "title": "...", "description": "...", "completed": false, "category_id": 1 }
const createTask = (task) =>
  request('POST', 'tasks', task, { Prefer: 'return=representation' });

// PATCH /tasks?id=eq.1   body: only the fields to change, e.g. { "category_id": 2 }
// Used for editing (title, description, category), toggling completion
// and changing the category directly from the list.
const updateTask = (id, fields) =>
  request('PATCH', `tasks?id=eq.${id}`, fields, { Prefer: 'return=representation' });

// DELETE /tasks?id=eq.1
const deleteTask = (id) => request('DELETE', `tasks?id=eq.${id}`);

// ---------- rendering ----------

// Creates an <option> element (textContent, never innerHTML, for user data).
function makeOption(value, text) {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = text;
  return option;
}

// Fills a <select> with one option per category, keeping the first
// "placeholder" option and the currently selected value.
function fillCategorySelect(select, firstOptionText) {
  const previous = select.value;
  select.replaceChildren(makeOption('', firstOptionText));
  for (const category of categories) {
    select.appendChild(makeOption(String(category.id), category.name));
  }
  // Restore the previous choice if that category still exists.
  if (categories.some((c) => String(c.id) === previous)) select.value = previous;
}

function renderCategories() {
  categoryList.replaceChildren();
  if (categories.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'No categories yet. Add one below.';
    categoryList.appendChild(empty);
  }
  for (const category of categories) {
    const li = document.createElement('li');
    li.className = 'category-item';
    const name = document.createElement('span');
    name.textContent = category.name;
    const id = document.createElement('small');
    id.className = 'category-id';
    id.textContent = `id ${category.id}`;
    li.append(name, id);
    categoryList.appendChild(li);
  }
  fillCategorySelect(taskCategorySelect, '-- choose a category --');
  fillCategorySelect(filterCategory, 'All categories');
}

// Inline <select> on each task: changing it sends PATCH { category_id }.
function buildInlineCategorySelect(task) {
  const select = document.createElement('select');
  select.className = 'task-category-select';
  select.setAttribute('aria-label', `Category of task ${task.id}`);
  if (task.category_id === null) {
    select.appendChild(makeOption('', 'No category'));
  }
  for (const category of categories) {
    select.appendChild(makeOption(String(category.id), category.name));
  }
  select.value = task.category_id === null ? '' : String(task.category_id);
  select.addEventListener('change', () => onChangeCategory(task, select.value));
  return select;
}

function renderTasks(tasks) {
  taskList.replaceChildren();
  if (tasks.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    const filtered = filterCategory.value !== '' || filterStatus.value !== '';
    empty.textContent = filtered ? 'No tasks match the selected filters.' : 'No tasks yet. Add one above!';
    taskList.appendChild(empty);
    return;
  }

  for (const task of tasks) {
    const item = document.createElement('div');
    item.className = 'task-item' + (task.completed ? ' completed' : '');
    item.dataset.id = task.id;

    const title = document.createElement('h3');
    title.className = 'task-title';
    title.textContent = task.title;

    const description = document.createElement('p');
    description.className = 'task-description';
    description.textContent = task.description || '';

    const meta = document.createElement('div');
    meta.className = 'task-meta';

    // Category name comes from the embedded relation: task.categories.name
    const badge = document.createElement('span');
    const categoryName = task.categories?.name;
    badge.className = 'category-badge' + (categoryName ? '' : ' no-category');
    badge.textContent = categoryName || 'No category';

    const status = document.createElement('span');
    status.className = 'task-status';
    status.textContent = task.completed ? 'Completed' : 'Not completed';

    meta.append(badge, status);

    const actions = document.createElement('div');
    actions.className = 'task-actions';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'toggle-task';
    toggleBtn.textContent = task.completed ? 'Mark incomplete' : 'Mark complete';
    toggleBtn.addEventListener('click', () => onToggle(task));

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'edit-task';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => onEdit(task.id));

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'delete-task';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', () => onDelete(task.id));

    actions.append(buildInlineCategorySelect(task), toggleBtn, editBtn, deleteBtn);
    item.append(title, description, meta, actions);
    taskList.appendChild(item);
  }
}

// Reads the filter bar and returns { categoryId, completed } for getTasks().
function currentFilters() {
  return { categoryId: filterCategory.value, completed: filterStatus.value };
}

async function loadCategories() {
  try {
    categories = await getCategories();
    renderCategories();
  } catch (error) {
    showStatus(`Could not load categories. ${error.message}`, true);
  }
}

async function loadTasks() {
  try {
    const tasks = await getTasks(currentFilters());
    renderTasks(tasks);
  } catch (error) {
    showStatus(`Could not load tasks. ${error.message}`, true);
  }
}

// ---------- category form ----------

categoryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = categoryNameInput.value.trim();
  if (!name) {
    showStatus('Category name is required.', true);
    return;
  }
  categorySubmit.disabled = true;
  try {
    await createCategory(name);
    categoryForm.reset();
    showStatus(`Category "${name}" added.`);
    await loadCategories();
  } catch (error) {
    showStatus(`Could not add category. ${error.message}`, true);
  } finally {
    categorySubmit.disabled = false;
  }
});

// ---------- task form / event handlers ----------

function resetForm() {
  editingId = null;
  form.reset();
  submitButton.textContent = 'Add task';
  formHeading.textContent = 'Add a task';
  cancelButton.hidden = true;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const title = titleInput.value.trim();
  const description = descriptionInput.value.trim();
  const categoryId = taskCategorySelect.value;
  if (!title) {
    showStatus('Title is required.', true);
    return;
  }
  if (!categoryId) {
    showStatus('Please choose a category.', true);
    return;
  }

  const fields = {
    title,
    description: description || null,
    category_id: Number(categoryId),
  };

  submitButton.disabled = true;
  try {
    if (editingId === null) {
      await createTask({ ...fields, completed: false });
      showStatus('Task added.');
    } else {
      await updateTask(editingId, fields);
      showStatus('Task updated.');
    }
    resetForm();
    await loadTasks();
  } catch (error) {
    showStatus(`Could not save task. ${error.message}`, true);
  } finally {
    submitButton.disabled = false;
  }
});

cancelButton.addEventListener('click', () => {
  resetForm();
  showStatus('Edit cancelled.');
});

async function onEdit(id) {
  try {
    const task = await getTaskById(id);
    editingId = task.id;
    titleInput.value = task.title;
    descriptionInput.value = task.description || '';
    taskCategorySelect.value = task.category_id === null ? '' : String(task.category_id);
    submitButton.textContent = 'Save changes';
    formHeading.textContent = `Edit task #${task.id}`;
    cancelButton.hidden = false;
    titleInput.focus();
  } catch (error) {
    showStatus(`Could not load task for editing. ${error.message}`, true);
  }
}

async function onToggle(task) {
  try {
    await updateTask(task.id, { completed: !task.completed });
    showStatus(task.completed ? 'Task marked as incomplete.' : 'Task marked as completed.');
    await loadTasks();
  } catch (error) {
    showStatus(`Could not change task status. ${error.message}`, true);
  }
}

async function onChangeCategory(task, newCategoryId) {
  try {
    const categoryId = newCategoryId === '' ? null : Number(newCategoryId);
    await updateTask(task.id, { category_id: categoryId });
    showStatus(`Category of "${task.title}" changed.`);
    await loadTasks();
  } catch (error) {
    showStatus(`Could not change category. ${error.message}`, true);
    await loadTasks(); // re-render so the <select> shows the real value again
  }
}

async function onDelete(id) {
  try {
    await deleteTask(id);
    if (editingId === id) resetForm();
    showStatus('Task deleted.');
    await loadTasks();
  } catch (error) {
    showStatus(`Could not delete task. ${error.message}`, true);
  }
}

// Filters: every change sends a new GET request with the filter parameters.
filterCategory.addEventListener('change', loadTasks);
filterStatus.addEventListener('change', loadTasks);
filterReset.addEventListener('click', () => {
  filterCategory.value = '';
  filterStatus.value = '';
  loadTasks();
});

// ---------- start ----------

function hasPlaceholders(cfg) {
  return cfg.supabaseUrl.includes('YOUR-PROJECT-REF') ||
    cfg.supabasePublishableKey.includes('REPLACE_ME');
}

async function init() {
  try {
    const response = await fetch('config.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`config.json returned ${response.status}`);
    config = await response.json();
    if (!config.supabaseUrl || !config.supabasePublishableKey) {
      throw new Error('config.json must contain supabaseUrl and supabasePublishableKey');
    }
    if (hasPlaceholders(config)) {
      throw new Error('config.json still contains placeholder values. ' +
        'Put your Supabase project URL and publishable key into config.json.');
    }
  } catch (error) {
    showStatus(`Could not load configuration. ${error.message}`, true);
    return;
  }
  await loadCategories(); // categories first, so the <select>s are filled
  await loadTasks();
}

init();
