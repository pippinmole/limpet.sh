//go:build linux

package control

import (
	"errors"
	"net"
	"syscall"

	"golang.org/x/sys/unix"
)

func peerUID(conn net.Conn) (uint32, error) {
	u, ok := conn.(*net.UnixConn)
	if !ok {
		return 0, errors.New("control: peer credentials unavailable")
	}

	raw, err := u.SyscallConn()
	if err != nil {
		return 0, err
	}

	var (
		cred    *unix.Ucred
		sockErr error
	)

	if err := raw.Control(func(fd uintptr) { cred, sockErr = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED) }); err != nil {
		return 0, err
	}

	if sockErr != nil {
		return 0, sockErr
	}

	if cred == nil {
		return 0, syscall.EACCES
	}

	return cred.Uid, nil
}
