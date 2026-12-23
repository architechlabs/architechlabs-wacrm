import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './select';

function closed(value: string) {
  return renderToStaticMarkup(
    h(
      Select,
      { value },
      h(SelectTrigger, null, h(SelectValue, null)),
      h(
        SelectContent,
        null,
        h(SelectItem, { value: '__all__' }, 'All organizations'),
        h(
          SelectGroup,
          null,
          ['id-1'].map((id) => h(SelectItem, { key: id, value: id }, 'Acme'))
        )
      )
    )
  );
}

describe('Select', () => {
  it('shows the label of the chosen item while closed', () => {
    expect(closed('__all__')).toContain('>All organizations<');
    expect(closed('__all__')).not.toContain('>__all__<');
  });

  it('finds labels inside groups and lists', () => {
    expect(closed('id-1')).toContain('>Acme<');
    expect(closed('id-1')).not.toContain('>id-1<');
  });
});
