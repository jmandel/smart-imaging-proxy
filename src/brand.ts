// The same seven folded strokes are used on the account page and tab icon.
export const brandIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 36 36" fill="none" aria-hidden="true">
${Array.from({ length: 7 }, (_, i) => `<path transform="translate(0 ${i * 4})" d="M1 9L14 1L23 10L35 2" stroke="${["#3060b0", "#3060b0", "#ca3824", "#ca3824", "#b87d09", "#b87d09", "#67717b"][i]}" stroke-width="2.3"/>`).join("")}</svg>`;
