export type Theme = 'light' | 'dark'

export function currentTheme(): Theme {
  const set = document.documentElement.dataset.theme
  if (set === 'light' || set === 'dark') return set
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function setupThemeToggle(button: HTMLButtonElement): void {
  const show = () => {
    const theme = currentTheme()
    const next = theme === 'dark' ? 'light' : 'dark'
    button.dataset.current = theme
    button.setAttribute('aria-label', `Switch to ${next} mode`)
    button.title = `Switch to ${next} mode`
  }
  show()
  button.hidden = false
  button.addEventListener('click', () => {
    const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    try { localStorage.setItem('theme', next) } catch { /* private mode */ }
    show()
  })
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', show)
}
