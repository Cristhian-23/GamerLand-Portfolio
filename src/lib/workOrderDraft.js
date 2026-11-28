// Evidence and review metadata can refresh without changing the work being edited.
const editableItems = items => items.map(item => ({
  id:item.id,
  laborCost:item.laborCost,
  warrantyDays:item.warrantyDays,
  complexity:item.complexity || 'BASICA',
  estimatedDays:item.estimatedDays ?? 0,
  timelineNotes:item.timelineNotes || '',
  notes:item.notes || '',
  partLines:(item.partLines || []).map(part => ({
    inventoryId:part.inventoryId,name:part.name,quantity:part.quantity,
    unitCost:part.unitCost,unitPrice:part.unitPrice,
  })),
}));

export const hasWorkItemChanges = (draft, saved) =>
  JSON.stringify(editableItems(draft)) !== JSON.stringify(editableItems(saved));
