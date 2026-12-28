import { offlineFile } from '../interactive/offlineFile';
import { checkDeck, type Deck } from './model';

/** 导出一份空白练习。作答记录、关联 id、图示进度和原对话留在应用里。 */
export async function exportPractice(deck:Deck) {
  if (!checkDeck(deck)) throw new Error('题目不完整。');
  const {default:bundle} = await import('virtual:mindnova-file-practice');
  const items = deck.items.map(({topic,mode,prompt,clue,correct,bridge,options})=>({
    topic,mode,prompt,clue,correct,bridge,options:options.map(({text,why})=>({text,why})),
  }));
  offlineFile('练习 ' + deck.title,'practice',{title:deck.title,items},bundle);
}
