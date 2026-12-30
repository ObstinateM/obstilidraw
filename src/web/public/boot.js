// Runs before the first paint: the theme, and where Excalidraw finds its fonts.
window.EXCALIDRAW_ASSET_PATH = "/excalidraw/"
var theme = localStorage.getItem("obstilidraw-theme")
if (theme !== "light" && theme !== "dark") theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
document.documentElement.dataset.theme = theme
