package main

import "syscall"

// restrictFiles makes everything this program creates private to its user.
func restrictFiles() { syscall.Umask(0o077) }
