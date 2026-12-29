Write-Output "SHOWN $([Environment]::Version) $([Environment]::ProcessorCount) $([GC]::GetGCMemoryInfo().TotalAvailableMemoryBytes)"
