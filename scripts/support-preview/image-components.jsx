// Isolated component fixture. All attachments and messages remain in this tab.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '../../src/i18n.jsx';
import { useConversationDraft } from '../../src/views/honnmono/support/useConversationDraft.js';
import Composer from '../../src/views/honnmono/support/Composer.jsx';
import ImageViewer from '../../src/components/ImageViewer.jsx';
import { SUPPORT_LIMITS } from '../../src/lib/supportConfig.js';

export function mount(node, imageUrl) {
  function Fixture() {
    const [index, setIndex] = useState(null), [sent, setSent] = useState([]);
    const draft = useConversationDraft(1);
    return <I18nProvider>
      <Composer draft={draft} limits={SUPPORT_LIMITS} onSend={({files}) => setSent(files.map(file => file.name))}>
        <div data-drop-target>Drop target</div>
      </Composer>
      <output data-sent>{sent.join(',')}</output>
      <button onClick={() => setIndex(0)}>Open fixture image</button>
      {index !== null && <ImageViewer src={imageUrl + '#' + index} name={'fixture-' + index}
        onClose={() => setIndex(null)}
        onPrevious={index > 0 ? () => setIndex(index - 1) : null}
        onNext={index < 1 ? () => setIndex(index + 1) : null} />}
    </I18nProvider>;
  }
  createRoot(node).render(<Fixture />);
}
