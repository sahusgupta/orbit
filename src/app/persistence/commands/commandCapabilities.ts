import { managementCommandProtocol, managementCommandTypes, maximumManagementCommandBytes, type ManagementCommand } from '../../../domain/managementCommands';
import { commandRecord } from './protocol';

/** A successful legacy response can recognize fewer types than a new client requested. */
export function recognizedCommandTypes(value: unknown): ManagementCommand['type'][] | null {
  if (!commandRecord(value) || value.ok !== true) return null;
  if (value.commands === undefined || value.commands === null) return [];
  const commands = value.commands;
  if (!commandRecord(commands) || typeof commands.enabled !== 'boolean' || commands.protocol !== managementCommandProtocol
    || commands.maximumCommandBytes !== maximumManagementCommandBytes) return null;
  if (commands.types === undefined) return ['waitlist.arrive'];
  if (!commandRecord(commands.types) || !Object.keys(commands.types).length || Object.keys(commands.types).length > managementCommandTypes.length) return null;
  const types = commands.types;
  for (const [type, descriptor] of Object.entries(types)) {
    if (!managementCommandTypes.some((known) => known === type) || !commandRecord(descriptor)
      || Object.keys(descriptor).some((key) => key !== 'enabled' && key !== 'onlineOnly')
      || typeof descriptor.enabled !== 'boolean' || descriptor.onlineOnly !== (type !== 'waitlist.arrive')) return null;
  }
  return managementCommandTypes.filter((type) => Object.hasOwn(types, type));
}
export function commandTypeEnabled(value: unknown, type: ManagementCommand['type']): boolean {
  const recognized = recognizedCommandTypes(value);
  if (!recognized?.includes(type) || !commandRecord(value) || !commandRecord(value.commands) || value.commands.enabled !== true) return false;
  if (value.commands.types === undefined) return type === 'waitlist.arrive';
  return commandRecord(value.commands.types) && commandRecord(value.commands.types[type]) && value.commands.types[type].enabled === true;
}
