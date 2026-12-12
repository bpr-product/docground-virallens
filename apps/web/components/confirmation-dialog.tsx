'use client';
import {useEffect,useId,useRef} from 'react';
/** Shared app-owned destructive confirmation. A native dialog element is
 * rendered with application styling and top-layer focus containment; unlike
 * window.confirm it does not block unrelated JavaScript or look like browser UI. */
export function ConfirmationDialog({title,description,confirmLabel,busy,error,destructive=true,onCancel,onConfirm}:{
    title:string;description:string;confirmLabel:string;busy:boolean;error?:string;destructive?:boolean;onCancel:()=>void;onConfirm:()=>void;
}){
    const ref=useRef<HTMLDialogElement>(null),cancelRef=useRef<HTMLButtonElement>(null),heading=useId(),details=useId();
    useEffect(()=>{
        const dialog=ref.current;if(!dialog)return;
        const before=document.activeElement;
        if(!dialog.open)dialog.showModal();
        cancelRef.current?.focus();
        return ()=>{if(dialog.open)dialog.close();if(before instanceof HTMLElement&&before.isConnected)before.focus();};
    },[]);
    return <dialog ref={ref} role="dialog" aria-modal="true" aria-labelledby={heading} aria-describedby={details} className="modal app-dialog" onCancel={e=>{e.preventDefault();if(!busy)onCancel();}}>
        <h2 id={heading}>{title}</h2>
        <p id={details}>{description}</p>
        {error&&<div className="notice error dialog-error" role="alert">{error}</div>}
        <div className="modal-actions"><button ref={cancelRef} type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button><button type="button" className={destructive?'danger':'primary'} disabled={busy} onClick={onConfirm}>{busy?'Working…':confirmLabel}</button></div>
    </dialog>;
}
