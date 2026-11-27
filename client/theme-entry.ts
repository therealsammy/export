import { setupThemeToggle } from './theme'

const button = document.querySelector<HTMLButtonElement>('[data-theme-toggle]')
if (button) setupThemeToggle(button)
