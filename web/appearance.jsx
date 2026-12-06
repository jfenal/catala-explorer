import {useLayoutEffect, useState} from "react";
import {Button} from "./ui.jsx";

const storageKey = "catalaexplorer_appearance";
const fontSizes = ["pf-v6-u-font-size-sm", "", "pf-v6-u-font-size-lg", "pf-v6-u-font-size-xl"];
const defaults = {fontSize: 1, dark: false};
const controlClass = "pf-v6-u-px-xs pf-v6-u-py-xs";

function savedAppearance() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    return {
      fontSize: Number.isInteger(saved?.fontSize) && Object.hasOwn(fontSizes, saved.fontSize)
        ? saved.fontSize : defaults.fontSize,
      dark: saved?.dark === true,
    };
  } catch {
    return defaults;
  }
}

export function AppearanceControls() {
  const [appearance, setAppearance] = useState(savedAppearance);
  const {fontSize, dark} = appearance;
  useLayoutEffect(() => {
    const {classList} = document.documentElement;
    classList.toggle("pf-v6-theme-dark", appearance.dark);
    fontSizes.forEach((name, index) => {
      if (name) classList.toggle(name, index === appearance.fontSize);
    });
    try {
      localStorage.setItem(storageKey, JSON.stringify(appearance));
    } catch {
      // The display settings still work when browser storage is unavailable.
    }
  }, [appearance]);

  const changeFont = direction => setAppearance(previous => ({...previous,
    fontSize: Math.min(fontSizes.length - 1, Math.max(0, previous.fontSize + direction)),
  }));
  return <div className="pf-v6-l-flex pf-m-gap-xs pf-m-nowrap" role="group" aria-label="Display settings">
    <Button className={controlClass} variant="plain" aria-label="Decrease font size" title="Decrease font size"
      disabled={fontSize === 0} onClick={() => changeFont(-1)}>A−</Button>
    <Button className={controlClass} variant="plain" aria-label="Increase font size" title="Increase font size"
      disabled={fontSize === fontSizes.length - 1} onClick={() => changeFont(1)}>A+</Button>
    <Button className={controlClass} variant="plain" aria-label="Night mode" aria-pressed={dark}
      title={dark ? "Switch to day mode" : "Switch to night mode"}
      onClick={() => setAppearance(previous => ({...previous, dark: !previous.dark}))}>{dark ? "☀" : "☾"}</Button>
  </div>;
}
