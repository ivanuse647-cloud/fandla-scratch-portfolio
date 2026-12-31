const filters = Array.from(document.querySelectorAll('[data-filter]'));
const projects = Array.from(document.querySelectorAll('.project'));
const search = document.querySelector('#search');
const empty = document.querySelector('#empty');
const count = document.querySelector('#result-count');
let selected = 'all';

function updateProjects() {
  const query = search.value.trim().toLocaleLowerCase('ru');
  let visible = 0;
  for (const project of projects) {
    const categoryMatches = selected === 'all' || project.dataset.category === selected;
    const text = (project.dataset.search + ' ' + project.querySelector('h3').textContent).toLocaleLowerCase('ru');
    const show = categoryMatches && text.includes(query);
    project.hidden = !show;
    if (show) visible++;
  }
  empty.hidden = visible !== 0;
  count.textContent = 'Показано проектов: ' + visible;
}
for (const button of filters) {
  button.addEventListener('click', () => {
    selected = button.dataset.filter;
    for (const item of filters) item.setAttribute('aria-pressed', String(item === button));
    updateProjects();
  });
}
search.addEventListener('input', updateProjects);
updateProjects();
