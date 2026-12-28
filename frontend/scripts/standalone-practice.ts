import { add } from '../src/features/interactive/elements';
import { apply, blank, checkDeck, type Deck, type Change } from '../src/features/practice/model';
import { renderPractice } from '../src/features/practice/render';
import { start } from './standalone-start';

start((main, deck: Deck) => {
  if (!checkDeck(deck)) throw new Error('题目不完整。');
  document.title = deck.title + ' · MindNova 练习';
  add(main, 'h1', '', deck.title);
  const body = add(main, 'div', 'practice-body');
  let progress = blank(deck.items);
  function update(action?: Change) {
    const next = action ? apply(deck.items, progress, action) : progress;
    if (!next) return;
    progress = next;
    renderPractice(body, deck, progress, update, !!action);
    if (!action) return;
    const lead = body.querySelector<HTMLElement>(action.type === 'pick' ? '.practice-feedback' : '.practice-question');
    lead?.focus({preventScroll:true});
    lead?.scrollIntoView({block:'nearest'});
  }
  update();
}, '这份练习内容不完整，请重新导出。');
