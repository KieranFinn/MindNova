import { useState } from 'react';
import { Hint } from '../../shared/Hint';
import { Modal } from '../../shared/Modal';
import type { ConversationNode } from '../../shared/types';
import type { MeetAction } from './meeting';

interface PartnerDialogProps {
  node: ConversationNode;
  nodes: ConversationNode[];
  /** 不能的原因，能就是空。 */
  why: (node: ConversationNode) => string;
  onChoose: (partnerId: string, action: MeetAction) => void;
  onClose: () => void;
}

/** 不用拖也能融合、延伸：选好另一个节点，后面的步骤和拖过去一样。手机和键盘都从这里走。 */
export function PartnerDialog({ node, nodes, why, onChoose, onClose }: PartnerDialogProps) {
  const [partnerId, setPartnerId] = useState('');
  const own = why(node);
  const partner = nodes.find((item) => item.id === partnerId);
  const invalid = !partner || Boolean(why(partner));
  return (
    <Modal title={`把「${node.title}」和另一个节点放在一起`} onClose={onClose}>
      {own ? <p>{own}</p> : (
        <>
          <Hint id="merge.partner">融合和延伸要求双方都没有子节点。融合会从两边各挑几条，长出一个新节点。延伸是从对方的回答继续，参考「{node.title}」的一句话。</Hint>
          <fieldset className="merge-side merge-partners">
            <legend>选另一个节点</legend>
            {nodes.filter((other) => other.id !== node.id).map((other) => {
              const reason = why(other);
              return (
                <label className={`merge-option ${reason ? 'off' : ''}`} key={other.id} title={reason || undefined}>
                  <span className="merge-choice">
                    <input
                      type="radio" name="partner" disabled={Boolean(reason)}
                      checked={other.id === partnerId} onChange={() => setPartnerId(other.id)}
                    />
                    <span>{other.title}</span>
                  </span>
                  <small>{reason ? reason.replace(/^「.*?」/, '') : `${other.rounds} 轮`}</small>
                </label>
              );
            })}
          </fieldset>
        </>
      )}
      <div className="modal-actions">
        <button className="button secondary" onClick={onClose}>{own ? '知道了' : '取消'}</button>
        {!own && (
          <>
            <button className="button secondary" disabled={invalid} onClick={() => onChoose(partnerId, 'extend')}>延伸</button>
            <button className="button primary" disabled={invalid} onClick={() => onChoose(partnerId, 'merge')}>融合</button>
          </>
        )}
      </div>
    </Modal>
  );
}
