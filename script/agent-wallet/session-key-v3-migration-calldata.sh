#!/usr/bin/env bash
# Builds (does NOT send) the owner Safe transaction that moves one V2 agent
# wallet to V3. Usage: gen_migration.sh SAFE KEY EXPIRY START END BACKUP "tok:cap ..." "target ..." V3 NEW4337
set -euo pipefail
SAFE=$1 KEY=$2 EXP=$3 SH=$4 EH=$5 BACKUP=$6 CAPS=$7 TARGETS=$8 V3=$9 N4337=${10}
OLD4337=0x49F49C72FE7B3A7EE418c5936Bd84af2dB57c8E5
V2=0xB8A927dfd18D87f5a041706b14424CBBA59Db270
packed=""
add() { # to data
  local to=$1 data=$2 len
  len=$(( (${#data} - 2) / 2 ))
  packed+=$(printf '00%s%064x%064x%s' "${to#0x}" 0 "$len" "${data#0x}")
}
add $SAFE $(cast calldata "enableModule(address)" $V3)
add $V3 $(cast calldata "setKeyPolicy(address,address,uint256,uint8,uint8)" $SAFE $KEY $EXP $SH $EH)
for tc in $CAPS; do add $V3 $(cast calldata "setTokenCaps(address,address,address,(uint256))" $SAFE $KEY ${tc%%:*} "(${tc##*:})"); done
for t in $TARGETS; do add $V3 $(cast calldata "setAllowedTarget(address,address,bool)" $SAFE $t true); done
add $V3 $(cast calldata "setBackupKey(address,address)" $SAFE $BACKUP)
add $SAFE $(cast calldata "enableModule(address)" $N4337)
add $SAFE $(cast calldata "setFallbackHandler(address)" $N4337)
# module list after the two enables: N4337 -> V3 -> OLD4337 -> V2 -> SENTINEL
add $SAFE $(cast calldata "disableModule(address,address)" $V3 $OLD4337)
add $SAFE $(cast calldata "disableModule(address,address)" $V3 $V2)
cast calldata "multiSend(bytes)" 0x$packed
