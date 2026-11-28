import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

configure({ asyncUtilTimeout: 5000 });

if (typeof URL !== 'undefined') {
  if (!URL.createObjectURL) {
    URL.createObjectURL = () => 'blob:mock-object-url';
  }
  if (!URL.revokeObjectURL) {
    URL.revokeObjectURL = () => {};
  }
}

// Prevent jsdom "Not implemented: navigation to another Document" on programmatic file download clicks
if (typeof HTMLAnchorElement !== 'undefined') {
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.hasAttribute('download') || (this.href && this.href.startsWith('blob:'))) {
      return;
    }
    return origClick.call(this);
  };
}
