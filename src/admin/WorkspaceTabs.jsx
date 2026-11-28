import React, {useRef} from 'react';
import {Icon} from '../components/UI';

export function WorkspaceTabs({id, label, tabs, value, onChange}) {
  const buttons = useRef([]);
  const selectByKey = (event, index) => {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : null;
    if (next === null) return;
    event.preventDefault();
    onChange(tabs[next].id);
    buttons.current[next]?.focus();
  };
  return <div className="workspace-tabs" role="tablist" aria-label={label}>
    {tabs.map((tab, index) => <button key={tab.id} ref={element => {buttons.current[index] = element;}}
      type="button" role="tab" id={`${id}-tab-${tab.id}`} aria-controls={`${id}-panel-${tab.id}`}
      aria-selected={value === tab.id} tabIndex={value === tab.id ? 0 : -1}
      onClick={() => onChange(tab.id)} onKeyDown={event => selectByKey(event, index)}>
      {tab.icon && <Icon name={tab.icon} size={17}/>}<span>{tab.label}</span>
      {tab.count > 0 && <small>{tab.count}</small>}
    </button>)}
  </div>;
}

export function WorkspacePanel({id, name, active, children, className = ''}) {
  return <div role="tabpanel" id={`${id}-panel-${name}`} aria-labelledby={`${id}-tab-${name}`}
    tabIndex={0} hidden={!active} className={`workspace-panel ${className}`}>{children}</div>;
}
