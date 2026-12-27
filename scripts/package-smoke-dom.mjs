export function selectOptionExpression(label, optionText) {
  if (typeof label !== 'string' || !label || typeof optionText !== 'string' || !optionText) {
    throw new Error('Packaged smoke select labels and option text must be non-empty strings.');
  }
  return `(() => {
    const labelText = ${JSON.stringify(label)};
    const optionText = ${JSON.stringify(optionText)};
    let select = [...document.querySelectorAll('select[aria-label]')].find(
      item => item.getAttribute('aria-label') === labelText
    );
    if (!select) {
      const targetLabel = [...document.querySelectorAll('label')].find(
        item => item.textContent?.trim() === labelText
      );
      select = targetLabel?.htmlFor
        ? document.getElementById(targetLabel.htmlFor)
        : targetLabel?.querySelector('select');
    }
    if (!(select instanceof HTMLSelectElement)) {
      throw new Error('Select not found: ' + labelText);
    }
    const option = [...select.options].find(item => item.textContent?.trim() === optionText);
    if (!option) throw new Error('Option not found: ' + optionText);
    select.value = option.value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value;
  })()`;
}
